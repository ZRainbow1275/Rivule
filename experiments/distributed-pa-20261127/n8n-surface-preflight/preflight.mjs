// Offline policy. Inputs are locally reviewed facts, not provider assertions.
export function selectReadRoute(e) {
  if (!e || e.exactOriginal !== true || e.workspaceApproved !== true) return "manual";
  if (e.surface === "instance-mcp") return "reference-only";
  if (e.surface === "rest" && e.metadataOnly === true && e.projectBound === true &&
      Array.isArray(e.scopes) && e.scopes.length === 1 && e.scopes[0] === "execution:read")
    return "rest-metadata-candidate";
  return "manual";
}
