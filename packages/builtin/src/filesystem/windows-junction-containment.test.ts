import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, symlink, writeFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { withinDirectory, writableTarget } from "./paths.ts";

describe.skipIf(process.platform !== "win32")("Windows junction containment without administrator privileges", () => {
  it("rejects escaped read and write targets, permits internal junctions, and refuses broken junctions", async () => {
    const base = await mkdtemp(join(tmpdir(), "desklattice-junction-fixture-"));
    const root=join(base,"root"),outside=join(base,"outside"),inside=join(root,"inside");
    try {
      await mkdir(root); await mkdir(outside); await mkdir(inside);
      await writeFile(join(outside,"synthetic.txt"),"outside"); await writeFile(join(inside,"synthetic.txt"),"inside");
      await symlink(outside,join(root,"escape"),"junction"); await symlink(inside,join(root,"local"),"junction"); await symlink(join(base,"missing"),join(root,"broken"),"junction");
      await expect(withinDirectory(root,"escape/synthetic.txt")).rejects.toMatchObject({outcome:{kind:"rejected",error:{code:"outside_resource"}}});
      await expect(writableTarget(root,"escape/new.txt")).rejects.toMatchObject({outcome:{kind:"rejected",error:{code:"outside_resource"}}});
      expect(await withinDirectory(root,"local/synthetic.txt")).toBe(await realpath(join(inside,"synthetic.txt")));
      await expect(writableTarget(root,"broken/new.txt")).rejects.toBeDefined();
    } finally {
      // Only the exact mkdtemp-created fixture, never a project or user-selected path.
      if ((await realpath(dirname(base))).toLowerCase() === (await realpath(tmpdir())).toLowerCase()) await rm(base,{recursive:true,force:true});
    }
  });
});
