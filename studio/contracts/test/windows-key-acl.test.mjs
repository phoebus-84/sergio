import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { aclCheckFailure, assertPrivateWindowsAcl } from "../src/windows-key-acl.mjs";
const user = "S-1-5-21-123-1000";
const privateAcl = () => ({ owner: user, current: user, access: [user, "S-1-5-18", "S-1-5-32-544"].map((sid) => ({ sid, allow: true })) });
describe("Windows operator-key ACL", () => {
  it("permits only the current owner and OS-privileged identities", () => { assert.doesNotThrow(() => assertPrivateWindowsAcl(privateAcl())); });
  it("refuses broad inherited groups or another user", () => {
    for (const sid of ["S-1-1-0", "S-1-5-32-545", "S-1-5-21-123-2000"]) {
      const acl = privateAcl(); acl.access.push({ sid, allow: true });
      assert.throws(() => assertPrivateWindowsAcl(acl), /another identity/);
    }
  });
  it("fails closed for missing ACL data, an unexpected owner or an unresolvable entry", () => {
    for (const acl of [null, {}, { ...privateAcl(), owner: "S-1-5-21-other" }, { ...privateAcl(), access: [{}] }]) assert.throws(() => assertPrivateWindowsAcl(acl), /permissions/);
  });
  it("says why the ACL could not be read", () => {
    assert.match(aclCheckFailure({ code: "ENOENT" }), /not found on PATH/);
    assert.match(aclCheckFailure({ code: "ETIMEDOUT", signal: "SIGTERM" }), /did not answer/);
    assert.match(aclCheckFailure(new SyntaxError("Unexpected end of JSON input")), /not understood/);
    assert.equal(aclCheckFailure({ status: 1, stderr: "warning\r\nSome or all identity references could not be translated.\r\n" }), "powershell.exe ended with 1: Some or all identity references could not be translated.");
    assert.equal(aclCheckFailure({ status: 1, stderr: "" }), "powershell.exe ended with 1");
  });
  it("does not interpret a deny entry as an access grant", () => {
    const acl = privateAcl(); acl.access.push({ sid: "S-1-1-0", allow: false }); assert.doesNotThrow(() => assertPrivateWindowsAcl(acl));
  });
});
