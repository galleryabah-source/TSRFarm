const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Deny-by-default route policy for the same-origin API proxy.
 * Authorization and tenant ownership remain enforced by the upstream API.
 */
export function isApiProxyRouteAllowed(path, method) {
  const tenant = path[0] === "tenants" && UUID.test(path[1] ?? "");
  const farm = tenant && path[2] === "farms" && UUID.test(path[3] ?? "");
  const plot = farm && path[4] === "plots" && UUID.test(path[5] ?? "");
  const cycle = tenant && path[2] === "planting-cycles" && UUID.test(path[3] ?? "");
  const plotCycles = tenant && path[2] === "plots" && UUID.test(path[3] ?? "") && path[4] === "planting-cycles";
  const sync = tenant && path[2] === "sync";
  const costingPolicies = tenant && path[2] === "production-costing-policies";
  const analytics = tenant && path[2] === "analytics";
  const costingPolicy = costingPolicies && path.length === 4 && UUID.test(path[3] ?? "");
  const costingPolicyAction = costingPolicies && path.length === 5 &&
    UUID.test(path[3] ?? "") && ["rules", "approve"].includes(path[4] ?? "");

  return (
    (path.length === 1 && path[0] === "crops" && method === "GET") ||
    (tenant && path.length === 3 && path[2] === "farms" && ["GET", "POST"].includes(method)) ||
    (farm && path.length === 5 && path[4] === "plots" && ["GET", "POST"].includes(method)) ||
    (plot && path.length === 6 && method === "PATCH") ||
    (plotCycles && path.length === 5 && ["GET", "POST"].includes(method)) ||
    (cycle && path.length === 5 && path[4] === "status" && method === "POST") ||
    (cycle && path.length === 5 && path[4] === "observations" && ["GET", "POST"].includes(method)) ||
    (cycle && path.length === 5 && path[4] === "field-guide" && method === "GET") ||
    (analytics && path.length === 4 && ["overview", "trends"].includes(path[3] ?? "") && method === "GET") ||
    (costingPolicies && path.length === 3 && ["GET", "POST"].includes(method)) ||
    (costingPolicy && method === "GET") ||
    (costingPolicyAction && path[4] === "rules" && method === "POST") ||
    (costingPolicyAction && path[4] === "approve" && method === "POST") ||
    (sync && path.length === 4 && path[3] === "bootstrap" && method === "POST") ||
    (sync && path.length === 6 && path[3] === "bootstrap" && UUID.test(path[4] ?? "") && path[5] === "items" && method === "GET") ||
    (sync && path.length === 4 && path[3] === "batches" && method === "POST") ||
    (sync && path.length === 4 && path[3] === "changes" && method === "GET")
  );
}
