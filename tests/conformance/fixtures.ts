import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { libraryFromSpec, type ProgramLibrarySpec } from "../../src/core/library";

export const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../fixtures/1.0");

function directories(path: string) {
  return readdirSync(path, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

export const cases = directories(fixtures).flatMap((area) =>
  directories(join(fixtures, area)).map((name) => `${area}/${name}`),
);

export const hasFixture = (id: string, file: string) => existsSync(join(fixtures, id, file));
export const readFixture = (id: string, file: string) => readFileSync(join(fixtures, id, file), "utf8");
export const fixtureJSON = <T>(id: string, file: string): T => JSON.parse(readFixture(id, file));

export const spec = fixtureJSON<ProgramLibrarySpec>("", "library.json");
export const library = libraryFromSpec(spec, { Upper: ({ text }) => String(text ?? "").toUpperCase() });
