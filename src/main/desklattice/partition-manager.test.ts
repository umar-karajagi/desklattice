import {expect,it} from "vitest";
import {isAllowedBrowserUrl} from "./partition-manager.ts";
it("permits HTTPS and owned loopback without credentials",()=>{
 expect(isAllowedBrowserUrl("https://example.test/")).toBe(true);
 expect(isAllowedBrowserUrl("http://127.0.0.1:4173/mock")).toBe(true);
 for(const u of ["http://example.test","file:///tmp/file","javascript:1","data:text/html,a","https://x:y@example.test"])expect(isAllowedBrowserUrl(u)).toBe(false);
});
