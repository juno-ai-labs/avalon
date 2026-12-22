import { readFile } from "node:fs/promises";

const MARK = /^\s*(?:#|\/\/) docs:(start|end)\s*(\S*)\s*$/u;

/**
 * The part of a sample file a page shows. `docs:start [region]` and `docs:end`
 * comments mark it, so a file can be a whole runnable program and a page can
 * show only the lines that matter. Regions with one name are joined; a file
 * with no marks is shown whole.
 */
export function sampleRegion(source: string, region: string, where: string): string {
  const lines = source.trimEnd().split("\n");
  if (!lines.some((line) => MARK.test(line))) {
    if (region) throw new Error(`${where} has no regions, so "${region}" is not in it.`);
    return lines.join("\n");
  }
  const parts: string[] = [];
  let open: string[] | null = null;
  let taking = false;
  for (const line of lines) {
    const mark = MARK.exec(line);
    if (!mark) {
      if (taking) open?.push(line);
      continue;
    }
    if (mark[1] === "start") {
      if (open) throw new Error(`${where} starts a region before it ends the last one.`);
      open = [];
      taking = mark[2] === region;
    } else {
      if (taking && open) parts.push(dedent(open));
      open = null;
      taking = false;
    }
  }
  if (open) throw new Error(`${where} has a docs:start with no docs:end.`);
  if (parts.length === 0) throw new Error(`${where} has no region "${region}".`);
  return parts.join("\n\n");
}

function dedent(lines: string[]): string {
  const indents = lines.filter((line) => line.trim() !== "").map((line) => /^\s*/u.exec(line)![0].length);
  const cut = Math.min(...indents);
  return lines.map((line) => line.slice(cut)).join("\n").replace(/^\n+|\s+$/gu, "");
}

export async function readSample(directory: string, file: string, region: string): Promise<string> {
  return sampleRegion(await readFile(`${directory}/${file}`, "utf8"), region, `samples/${file}`);
}
