import assert from "node:assert/strict";
import { test } from "node:test";
import xterm from "@xterm/xterm";
import {
  commandText,
  osc7Directory,
  oscLinkAllowed,
  sanitizePaste,
} from "./terminal-utils.ts";

test("paste cannot leave bracketed paste or carry control characters", () => {
  const out = sanitizePaste("a\x1b[201~\nrm -rf x\t\x03\x7f\u0085b");
  assert.equal(out, "a[201~\nrm -rf x\tb");
});

test("OSC 7 accepts only file://localhost directories", () => {
  assert.equal(
    osc7Directory("file://localhost/Users/a%20b", false),
    "/Users/a b",
  );
  assert.equal(osc7Directory("file://obcy-host/etc", false), null);
  assert.equal(osc7Directory("file:///etc", false), null);
  assert.equal(osc7Directory("https://localhost/etc", false), null);
  assert.equal(osc7Directory("file://localhost/C:/x", true), "C:/x");
});

test("OSC 8 links need a modifier and http(s)", () => {
  const plain = { ctrlKey: false, metaKey: false };
  assert.equal(oscLinkAllowed(plain, "https://example.com"), false);
  assert.equal(
    oscLinkAllowed({ ...plain, metaKey: true }, "https://example.com"),
    true,
  );
  assert.equal(
    oscLinkAllowed({ ...plain, ctrlKey: true }, "file:///etc/passwd"),
    false,
  );
});

/**
 * Reads back what a shell printed after its "$ " prompt, in 20 columns.
 * A number is a new width.
 */
async function typed(output: (string | number)[], join = true) {
  const terminal = new xterm.Terminal({
    cols: 20,
    rows: 8,
    allowProposedApi: true,
  });
  for (const part of ["$ ", ...output]) {
    if (typeof part === "number") terminal.resize(part, 8);
    else await new Promise<void>((done) => terminal.write(part, done));
  }
  return commandText(terminal.buffer.active, { row: 0, column: 2 }, join);
}

test("a long command stays one line", async () => {
  const command = "echo aaaaaaaaaaaaabbb/c";
  assert.equal(await typed([command]), command);
  // Bash wraps by printing a blank in the next row.
  assert.equal(await typed(["echo aaaaaaaaaaaaa \rbbb/c"]), command);
  // A wide character in the last two columns.
  const wide = "echo aaaaaaaaaaa漢bbb";
  assert.equal(await typed([wide]), wide);
});

test("real lines of a command are never joined", async () => {
  // Bash continues right below a full row.
  const full = "echo aaaaaaaaaaaaa";
  assert.equal(await typed([`${full} \r\x1b[A\r\nbbb`]), `${full}\nbbb`);
  // The next row has a wrap mark left over from older text.
  const over = (row: string) => [`${full}bbb\x1b[A\r$ ${row}\x1b[B\rbbb`];
  assert.equal(await typed(over("echo one\x1b[K")), "echo one\nbbb");
  // Blanks painted over old text.
  const blanks = `echo one${" ".repeat(10)}`;
  assert.equal(await typed(over(blanks)), `${blanks}\nbbb`);
  // A right prompt in the last column.
  assert.equal(
    await typed(over("echo one\x1b[K\x1b[8CRP")),
    "echo one        RP\nbbb",
  );
  // A wide character that did not fit leaves a blank at the edge.
  assert.equal(await typed(["echo aaaaaaaaaaaa 漢"]), "echo aaaaaaaaaaaa \n漢");
  // Terminals where a wrap cannot be proven.
  assert.equal(await typed([`${full}bbb`], false), `${full}\nbbb`);
});

test("a full row in zsh or bash stays apart from the next line", async () => {
  // Zsh: a smaller window fills the first row exactly, after Enter.
  for (const ps2 of ["", "> "])
    assert.equal(
      await typed([
        "{ echo aaaa",
        `\r\r\n\r\x1b[J${ps2}\x1b[K`,
        13,
        `\r\x1b[J${ps2}\x1b[K`,
        "L1:; }",
      ]),
      `{ echo aaaa\n${ps2}L1:; }`,
    );
  // Zsh without its line editor, with an empty second prompt.
  assert.equal(
    await typed(["{ : aaaaaaaaaaaaaa", "\r\n", "L1: x; }"]),
    "{ : aaaaaaaaaaaaaa\nL1: x; }",
  );
  // A typed blank after a backslash is alone in the second row.
  const slash = "{ : aaaaaaaaaaaab\\";
  assert.equal(
    await typed([`${slash} \r `, "\r\n", "L1:; }"]),
    `${slash} \nL1:; }`,
  );
  assert.equal(
    await typed([`${slash} \r\x1b[K `, "\r\r\n\r\x1b[J\x1b[K", "L1:; }"]),
    `${slash}\n \nL1:; }`,
  );
});
