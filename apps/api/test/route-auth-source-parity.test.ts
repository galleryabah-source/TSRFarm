import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

type ManifestRoute = {
  method: string;
  route: string;
  policyKind: string;
  permission: string;
  additionalGuard: string;
  sourceModule: string;
};

const apiRoot = resolve(fileURLToPath(new URL("..", import.meta.url)), "src");
const manifestPath = resolve(fileURLToPath(new URL("../../../docs/ROUTE_AUTHORIZATION_MANIFEST_2026-12-24.md", import.meta.url)));

function resolveSourceModule(moduleName: string): string {
  const normalized = moduleName.replace(/^\/+|\/+$/g, "").replace(/\.ts$/, "");
  const segments = normalized.split("/");
  for (let length = segments.length; length >= 1; length -= 1) {
    const candidate = resolve(apiRoot, "routes", ...segments.slice(0, length)) + ".ts";
    if (existsSync(candidate)) return candidate;
  }
  throw new Error("No route source file found for manifest module: " + moduleName);
}
function parseManifest(): ManifestRoute[] {
  const markdown = readFileSync(manifestPath, "utf8");
  const rows: ManifestRoute[] = [];
  const pattern = /^\|\s*\d+\s*\|\s*(GET|POST|PATCH|PUT|DELETE)\s*\|\s*`([^`]+)`\s*\|\s*`([^`]+)`\s*\|\s*([^|]+)\|\s*([^|]+)\|\s*`([^`]+)`\s*\|$/gm;
  for (const match of markdown.matchAll(pattern)) {
    rows.push({
      method: match[1]!,
      route: match[2]!,
      policyKind: match[3]!,
      permission: match[4]!.trim().replace(/^`|`$/g, ""),
      additionalGuard: match[5]!.trim(),
      sourceModule: match[6]!
    });
  }
  return rows;
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, child => walk(child, visit));
}

function stringValue(node: ts.Expression | undefined): string | null {
  if (!node) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return null;
}

function findRegisteredRoute(source: ts.SourceFile, method: string, route: string): ts.CallExpression[] {
  const matches: ts.CallExpression[] = [];
  const stringConstants = new Map<string, string>();
  walk(source, node => {
    if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name)) return;
    const value = stringValue(node.initializer);
    if (value !== null) stringConstants.set(node.name.text, value);
  });
  walk(source, node => {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
    const registeredMethod = node.expression.name.text.toUpperCase();
    if (registeredMethod !== method) return;
    const pathExpression = node.arguments[0];
    const registeredPath = stringValue(pathExpression) ??
      (pathExpression && ts.isIdentifier(pathExpression) ? stringConstants.get(pathExpression.text) : undefined);
    if (registeredPath === route) matches.push(node);
  });
  return matches;
}

function assertSupportedPermissionExpression(
  expression: ts.Expression | undefined,
  variables: Map<string, ts.Expression>,
  routeLabel: string,
  seen = new Set<string>()
): void {
  if (!expression) {
    throw new Error(`${routeLabel}: withTenantContext permission argument is missing`);
  }
  if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) {
    if (!/^[a-z_]+:[a-z_]+$/.test(expression.text)) {
      throw new Error(`${routeLabel}: unsupported permission token ${JSON.stringify(expression.text)}`);
    }
    return;
  }
  if (ts.isArrayLiteralExpression(expression)) {
    if (expression.elements.length === 0) {
      throw new Error(`${routeLabel}: empty permission array is not auditable`);
    }
    for (const element of expression.elements) {
      if (ts.isSpreadElement(element)) {
        throw new Error(`${routeLabel}: spread permission expressions require explicit audit support`);
      }
      assertSupportedPermissionExpression(element as ts.Expression, variables, routeLabel, seen);
    }
    return;
  }
  if (ts.isParenthesizedExpression(expression) ||
      ts.isAsExpression(expression) ||
      ts.isTypeAssertionExpression(expression) ||
      ts.isSatisfiesExpression(expression)) {
    assertSupportedPermissionExpression(expression.expression, variables, routeLabel, seen);
    return;
  }
  if (ts.isConditionalExpression(expression)) {
    // Both outcomes are statically enumerated; the condition selects between
    // known permissions but cannot introduce an unreviewed permission token.
    assertSupportedPermissionExpression(expression.whenTrue, variables, routeLabel, seen);
    assertSupportedPermissionExpression(expression.whenFalse, variables, routeLabel, seen);
    return;
  }
  if (ts.isIdentifier(expression)) {
    const name = expression.text;
    if (seen.has(name)) {
      throw new Error(`${routeLabel}: cyclic permission alias ${name}`);
    }
    const initializer = variables.get(name);
    if (!initializer) {
      throw new Error(`${routeLabel}: cannot resolve permission alias ${name}`);
    }
    const nextSeen = new Set(seen);
    nextSeen.add(name);
    assertSupportedPermissionExpression(initializer, variables, routeLabel, nextSeen);
    return;
  }
  throw new Error(
    `${routeLabel}: unsupported dynamic withTenantContext permission expression (${ts.SyntaxKind[expression.kind]})`
  );
}

function collectTenantPermissions(routeCall: ts.CallExpression): string[] {
  const permissions: string[] = [];
  const variables = new Map<string, ts.Expression>();
  walk(routeCall, node => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      variables.set(node.name.text, node.initializer);
    }
  });
  walk(routeCall, node => {
    if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return;
    if (node.expression.text !== "withTenantContext") return;
    const permissionArg = node.arguments[4];
    assertSupportedPermissionExpression(
      permissionArg,
      variables,
      `${routeCall.expression.getText()} at ${node.getSourceFile().fileName}:${node.getStart()}`
    );
    const directPermission = stringValue(permissionArg);
    if (directPermission) {
      permissions.push(directPermission);
      return;
    }
    const collect = (expression: ts.Expression | undefined, seen = new Set<string>()): void => {
      if (!expression) return;
      if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) {
        permissions.push(expression.text);
        return;
      }
      if (ts.isArrayLiteralExpression(expression)) {
        for (const element of expression.elements) {
          if (!ts.isSpreadElement(element)) collect(element as ts.Expression, seen);
        }
        return;
      }
      if (ts.isConditionalExpression(expression)) {
        collect(expression.whenTrue, seen);
        collect(expression.whenFalse, seen);
        return;
      }
      if (ts.isParenthesizedExpression(expression) ||
          ts.isAsExpression(expression) ||
          ts.isTypeAssertionExpression(expression) ||
          ts.isSatisfiesExpression(expression)) {
        collect(expression.expression, seen);
        return;
      }
      if (ts.isIdentifier(expression) && !seen.has(expression.text)) {
        const initializer = variables.get(expression.text);
        if (initializer) {
          const nextSeen = new Set(seen);
          nextSeen.add(expression.text);
          collect(initializer, nextSeen);
        }
      }
    };
    collect(permissionArg);
  });
  return [...new Set(permissions)];
}

function collectRoleCanPermissions(routeCall: ts.CallExpression): string[] {
  const permissions: string[] = [];
  walk(routeCall, node => {
    if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) ||
        node.expression.text !== "roleCan") return;
    const actorRole = node.arguments[0];
    const permission = stringValue(node.arguments[1]);
    if (actorRole && isActorRoleExpression(actorRole) &&
        permission && /^[a-z_]+:[a-z_]+$/.test(permission)) {
      permissions.push(permission);
    }
  });
  return [...new Set(permissions)];
}

function hasDeviceCredentialGuard(routeCall: ts.CallExpression): boolean {
  return containsIdentifier(routeCall, "authenticateSyncDevice") &&
    containsIdentifier(routeCall, "isAuthenticatedSyncDevice");
}

function containsIdentifier(routeCall: ts.CallExpression, identifier: string): boolean {
  let found = false;
  walk(routeCall, node => {
    if (ts.isIdentifier(node) && node.text === identifier) found = true;
  });
  return found;
}

function isActorRoleExpression(node: ts.Node): boolean {
  return ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "actor" &&
    node.name.text === "role";
}

function hasExplicitRoleGuard(routeCall: ts.CallExpression): boolean {
  let found = false;
  walk(routeCall, node => {
    if (found) return;
    if (ts.isCallExpression(node)) {
      if (ts.isIdentifier(node.expression) &&
          ["roleCan", "adminOnly"].includes(node.expression.text)) {
        found = true;
        return;
      }
      if (ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === "includes" &&
          node.arguments.some(isActorRoleExpression)) {
        const receiver = node.expression.expression;
        if (ts.isArrayLiteralExpression(receiver) &&
            receiver.elements.length > 0 &&
            receiver.elements.every(element => stringValue(element as ts.Expression) !== null)) {
          found = true;
          return;
        }
      }
    }
    if (ts.isBinaryExpression(node)) {
      const leftIsRole = isActorRoleExpression(node.left);
      const rightIsRole = isActorRoleExpression(node.right);
      if ((leftIsRole && stringValue(node.right as ts.Expression) !== null) ||
          (rightIsRole && stringValue(node.left as ts.Expression) !== null)) {
        found = true;
      }
    }
  });
  return found;
}

test("authorization manifest base policy matches the registered handler source", () => {
  const routes = parseManifest();
  assert.equal(routes.length, 91, "manifest must contain exactly 91 method/path policy rows");

  for (const route of routes) {
    const preferredSourcePath = resolveSourceModule(route.sourceModule);
    const routeDirectory = resolve(apiRoot, "routes");
    const sourcePaths = readdirSync(routeDirectory)
      .filter(file => file.endsWith(".ts"))
      .map(file => resolve(routeDirectory, file));
    const orderedSourcePaths = [
      preferredSourcePath,
      ...sourcePaths.filter(sourcePath => sourcePath !== preferredSourcePath)
    ];
    const sourceRegistrations = orderedSourcePaths.flatMap(sourcePath => {
      const sourceText = readFileSync(sourcePath, "utf8");
      const source = ts.createSourceFile(sourcePath, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
      return findRegisteredRoute(source, route.method, route.route).map(registration => ({ sourcePath, registration }));
    });

    assert.equal(
      sourceRegistrations.length,
      1,
      `${route.method} ${route.route}: expected exactly one source registration; manifest module hint was ${route.sourceModule}; found in [${sourceRegistrations.map(item => item.sourcePath).join(", ")}]`
    );

    const registration = sourceRegistrations[0]!.registration;
    const tenantPermissions = collectTenantPermissions(registration);
    const rolePermissions = collectRoleCanPermissions(registration);

    if (route.policyKind === "tenant_permission_plus_device") {
      assert.ok(
        hasDeviceCredentialGuard(registration),
        `${route.method} ${route.route}: manifest requires an authenticated device credential but the handler has no complete device-authentication guard`
      );
    }

    if (route.policyKind === "tenant_permission_plus_role_guard") {
      assert.ok(
        hasExplicitRoleGuard(registration),
        `${route.method} ${route.route}: manifest declares an additional role guard but no executable role guard was found in the handler`
      );
    }

    if (route.policyKind === "public") {
      assert.deepEqual(
        tenantPermissions,
        [],
        `${route.method} ${route.route}: public route unexpectedly uses tenant authorization`
      );
      continue;
    }

    if (route.policyKind === "oidc_identity") {
      assert.deepEqual(
        tenantPermissions,
        [],
        `${route.method} ${route.route}: identity discovery must not depend on selected tenant context`
      );
      assert.ok(
        containsIdentifier(registration, "verifyAccessToken"),
        `${route.method} ${route.route}: OIDC identity verification is missing from handler source`
      );
      continue;
    }

    const expectedPermissions = [
      ...route.permission.matchAll(/[a-z_]+:[a-z_]+/g),
      ...route.additionalGuard.matchAll(/[a-z_]+:[a-z_]+/g)
    ].map(match => match[0]);
    const actualPermissions = [...new Set([...tenantPermissions, ...rolePermissions])].sort();
    const uniqueExpectedPermissions = [...new Set(expectedPermissions)].sort();
    assert.ok(uniqueExpectedPermissions.length > 0, `${route.method} ${route.route}: manifest has no parseable permission`);
    assert.deepEqual(
      actualPermissions,
      uniqueExpectedPermissions,
      `${route.method} ${route.route}: manifest permission set must exactly match base and roleCan enforcement; expected [${uniqueExpectedPermissions.join(", ")}], found [${actualPermissions.join(", ")}]`
    );
  }
});
