// Finds the files a Bash command writes, from its text: redirects, sed -i, tee, cp, mv, rm...
// A script file, or a program that writes by itself, can't be seen from here.
import { existsSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const WRITERS =
  /^(g?sed|perl|tee|cp|mv|ln|install|rsync|rm|unlink|touch|truncate|shred|dd)$/;
const IN_PLACE = /^(-[a-zA-Z]*i|--in-place)/;
const SHELLS = /^(ba|z|da)?sh$/;
const INTERPRETERS = /^(node|deno|bun|python[\d.]*|ruby|perl)$/;
const PREFIXES = /^(env|command|sudo|time|nohup|exec|then|do|else|if|while|!)$/;
const WRITE_CALL =
  /writeFile|appendFile|createWriteStream|copyFile|rename(Sync)?\(|unlink|rmSync|write_text|write_bytes|os\.(remove|replace)|shutil\.|File\.write|open\([^)]*,\s*(mode\s*=\s*)?['"][wax+]/;

// Splits a command into tokens: { op } or { parts }. A part is text, { name } for a variable,
// or { run } for a command substitution (undefined when only the shell can know the value).
function tokenize(command) {
  const tokens = [];
  const heredocs = [];
  let parts = null;
  let i = 0;
  const add = (part) => (parts ??= []).push(part);
  const end = () => {
    if (parts) tokens.push({ parts });
    parts = null;
  };
  const separate = () => {
    end();
    tokens.push({ op: ";" });
  };
  const until = (mark) => {
    const at = command.indexOf(mark, i + 1);
    const text = command.slice(i + 1, at < 0 ? undefined : at);
    i = at < 0 ? command.length : at + 1;
    return text;
  };
  const dollar = () => {
    if (command[i + 1] === "(") {
      const from = i + 2;
      let depth = 0;
      for (i++; i < command.length; i++) {
        if (command[i] === "(") depth++;
        else if (command[i] === ")" && --depth === 0) break;
      }
      return add({ run: command.slice(from, i++) });
    }
    const match = /^\$(?:(\w+)|\{(\w+)\}|\{[^}]*\}|[@*#?!$-])/.exec(
      command.slice(i),
    );
    i += match ? match[0].length : 1;
    if (!match) return add("$");
    const name = match[1] ?? match[2];
    add(name ? { name } : { run: undefined });
  };

  while (i < command.length) {
    const c = command[i];
    const rest = command.slice(i);
    if (c === "\\") {
      if (command[i + 1] !== "\n") add(command[i + 1] ?? "");
      i += 2;
    } else if (c === "'") add(until("'"));
    else if (c === '"') {
      add("");
      for (i++; i < command.length && command[i] !== '"'; )
        if (command[i] === "$") dollar();
        else if (command[i] === "`") add({ run: until("`") });
        else {
          if (command[i] === "\\") i++;
          add(command[i++] ?? "");
        }
      i++;
    } else if (c === "$") dollar();
    else if (c === "`") add({ run: until("`") });
    else if (c === "#" && !parts) while (i < command.length && command[i] !== "\n") i++;
    else if (rest.startsWith("<<") && rest[2] !== "<") {
      end();
      const mark = /^<<-?\s*(["']?)([\w.-]+)\1/.exec(rest);
      if (mark) heredocs.push(mark[2]);
      i += mark ? mark[0].length : 2;
    } else if (c === ">" || rest.startsWith("&>")) {
      if (parts?.every((p) => /^\d$/.test(p))) parts = null; // the 2 of 2>
      end();
      const to = /^&?>{1,2}\|?(&[\d-]+)?/.exec(rest);
      if (!to[1]) tokens.push({ op: ">" });
      i += to[0].length;
    } else if (c === "\n") {
      separate();
      i++;
      for (const mark of heredocs.splice(0)) {
        const close = command
          .slice(i)
          .match(new RegExp(`^\\s*${mark.replace(/\W/g, "\\$&")}$`, "m"));
        i = close ? i + close.index + close[0].length : command.length;
      }
    } else if (/[;|&()<]/.test(c) || (!parts && /^[{}](\s|;|$)/.test(rest))) {
      if (c === "<") end();
      else separate();
      i++;
    } else if (/\s/.test(c)) {
      end();
      i++;
    } else {
      add(c);
      i++;
    }
  }
  end();
  return tokens;
}

// The arguments of a writer command that name the files it changes.
function filesOf(name, args) {
  const scripted = /^(g?sed|perl)$/.test(name);
  const copies = /^(cp|mv|ln|install|rsync)$/.test(name);
  const files = [];
  let needsScript = scripted;
  let target = null;
  for (let k = 0; k < args.length; k++) {
    const { text, known } = args[k];
    if (scripted && /^(-\w*[ef]|--expression|--file)$/.test(text)) {
      needsScript = false;
      k++;
    } else if (copies && text === "-t") target = args[++k];
    else if (/^(touch|truncate)$/.test(name) && /^-[rsdt]$/.test(text)) k++;
    else if ((text === "" && known) || /^-./.test(text)) continue;
    else if (needsScript) needsScript = false;
    else files.push(args[k]);
  }
  if (name === "dd")
    return files
      .filter(({ text }) => text.startsWith("of="))
      .map((file) => ({ ...file, text: file.text.slice(3) }));
  if (!copies) return files;
  target ??= files.pop();
  if (!target) return [];
  const into = files.map(({ text }) => ({ ...target, child: basename(text) }));
  return name === "mv" ? [...files, ...into] : into;
}

// Paths a command writes, resolved from `cwd`. null: a target the text doesn't show.
export function shellWrites(command, cwd, env = process.env, depth = 0) {
  const vars = { HOME: env.HOME, TMPDIR: env.TMPDIR };
  const targets = [];
  let dir = cwd;
  let interpreted = false;
  const nested = (text) => {
    if (depth < 4) targets.push(...shellWrites(text, dir, env, depth + 1));
  };
  // Variables get their value here, in the order the shell would set them.
  const expand = ({ parts }) => {
    let known = true;
    const text = parts
      .map((part) => {
        if (typeof part === "string") return part;
        if (part.run) nested(part.run);
        const value = part.name && vars[part.name];
        if (value === undefined) known = false;
        return value ?? "";
      })
      .join("");
    return { text, known };
  };
  const put = ({ text, known, child }) => {
    if (!known) return targets.push(null);
    const path = resolve(dir, text.replace(/^~(?=\/|$)/, env.HOME ?? "~"));
    if (path.startsWith("/dev/")) return;
    const folder =
      child &&
      (text.endsWith("/") || (existsSync(path) && statSync(path).isDirectory()));
    targets.push(folder ? join(path, child) : path);
  };
  const run = (words) => {
    while (words.length) {
      const set = /^(\w+)=([\s\S]*)$/.exec(words[0].text);
      if (set) vars[set[1]] = words[0].known ? set[2] : undefined;
      else if (!PREFIXES.test(words[0].text)) break;
      words.shift();
    }
    if (!words.length) return;
    const [{ text: first }, ...args] = words;
    const name = basename(first);
    const has = (re) => args.some(({ text }) => re.test(text));
    if (INTERPRETERS.test(name)) interpreted = true;
    if (name === "export") run(args);
    else if (name === "cd" && args[0]?.known) dir = resolve(dir, args[0].text);
    else if (name === "eval") nested(args.map(({ text }) => text).join(" "));
    else if (SHELLS.test(name)) {
      const at = args.findIndex(({ text }) => /^-\w*c$/.test(text));
      if (at >= 0 && args[at + 1]) nested(args[at + 1].text);
    } else if (name === "xargs" || name === "find") {
      const at = args.findIndex(({ text }) => WRITERS.test(basename(text)));
      const writes =
        at >= 0 && (!/sed|perl/.test(args[at].text) || has(IN_PLACE));
      if (writes || has(/^-delete$/)) targets.push(null);
    } else if (WRITERS.test(name) && (!/sed|perl/.test(name) || has(IN_PLACE)))
      filesOf(name, args).forEach(put);
  };

  let words = [];
  const tokens = tokenize(command);
  for (let k = 0; k < tokens.length; k++) {
    if (tokens[k].op === ">") {
      if (tokens[k + 1]?.parts) put(expand(tokens[++k]));
    } else if (tokens[k].op) {
      run(words);
      words = [];
    } else words.push(expand(tokens[k]));
  }
  run(words);

  // Inline code that calls a write function: every path it names counts as written.
  if (interpreted && WRITE_CALL.test(command))
    for (const [, , path] of command.matchAll(
      /(["'`])([^"'`\s()[\]{}]*[/.][^"'`\s()[\]{}]*)\1/g,
    ))
      targets.push(resolve(dir, path));
  return [...new Set(targets)];
}
