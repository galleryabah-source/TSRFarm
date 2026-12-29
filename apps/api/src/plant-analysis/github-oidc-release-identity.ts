import {
  createRemoteJWKSet,
  jwtVerify,
  type JWTVerifyGetKey,
  type JWTPayload
} from "jose";

export const GITHUB_ACTIONS_OIDC_ISSUER = "https://token.actions.githubusercontent.com";
const GITHUB_ACTIONS_JWKS_URL = new URL(
  "https://token.actions.githubusercontent.com/.well-known/jwks"
);

export type GitHubReleaseIdentityPolicy = {
  audience: string;
  repository: string;
  repositoryId: string;
  repositoryOwner: string;
  repositoryOwnerId: string;
  workflowRef: string;
  workflowSha: string;
  protectedRef: string;
  environment: string;
  expectedSourceCommitSha: string;
};

export type VerifiedGitHubReleaseIdentity = {
  issuer: typeof GITHUB_ACTIONS_OIDC_ISSUER;
  audience: string;
  repository: string;
  repositoryId: string;
  repositoryOwner: string;
  repositoryOwnerId: string;
  workflowRef: string;
  workflowSha: string;
  ref: string;
  sourceCommitSha: string;
  eventName: "push";
  environment: string;
  runId: string;
  runAttempt: number;
  tokenId: string;
  subject: string;
  builderIdentity: string;
  workflowRunUri: string;
};

export type GitHubReleaseIdentityResult =
  | { status: "verified"; identity: VerifiedGitHubReleaseIdentity }
  | {
      status: "blocked";
      reasonCode: "OIDC_TOKEN_INVALID" | "OIDC_IDENTITY_MISMATCH" | "OIDC_CLAIMS_INVALID";
    };

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

function fullSha(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
}

function positiveIntegerString(value: unknown): value is string {
  return typeof value === "string" && /^[1-9][0-9]*$/.test(value);
}

/**
 * Uses only GitHub's fixed public OIDC JWKS endpoint. The JWT itself is always
 * verified with jose; decoding claims without signature verification is forbidden.
 */
export function createGitHubActionsOidcKeySet(): JWTVerifyGetKey {
  return createRemoteJWKSet(GITHUB_ACTIONS_JWKS_URL);
}

/**
 * Verifies the short-lived GitHub Actions identity token against a release policy
 * supplied by the independently administered signer/admission process.
 *
 * This function authenticates workflow identity only. It does not sign an
 * artifact, grant database admission, or provide replay protection. The caller
 * must persist and reject previously consumed tokenId/runId/runAttempt tuples.
 */
export async function verifyGitHubReleaseIdentity(input: {
  token: string;
  keySet: JWTVerifyGetKey;
  policy: GitHubReleaseIdentityPolicy;
}): Promise<GitHubReleaseIdentityResult> {
  const { token, keySet, policy } = input;
  if (!nonEmptyString(token) || token.length > 16_384 ||
      !nonEmptyString(policy.audience) ||
      !nonEmptyString(policy.repository) ||
      !positiveIntegerString(policy.repositoryId) ||
      !nonEmptyString(policy.repositoryOwner) ||
      !positiveIntegerString(policy.repositoryOwnerId) ||
      !nonEmptyString(policy.workflowRef) ||
      !fullSha(policy.workflowSha) ||
      !nonEmptyString(policy.protectedRef) ||
      !nonEmptyString(policy.environment) ||
      !fullSha(policy.expectedSourceCommitSha)) {
    return { status: "blocked", reasonCode: "OIDC_CLAIMS_INVALID" };
  }

  let payload: JWTPayload;
  try {
    const verified = await jwtVerify(token, keySet, {
      issuer: GITHUB_ACTIONS_OIDC_ISSUER,
      audience: policy.audience,
      algorithms: ["RS256"],
      clockTolerance: 5,
      maxTokenAge: "5 minutes"
    });
    payload = verified.payload;
  } catch {
    return { status: "blocked", reasonCode: "OIDC_TOKEN_INVALID" };
  }

  const expectedSubject = `repo:${policy.repository}:environment:${policy.environment}`;
  const repository = payload.repository;
  const repositoryId = payload.repository_id;
  const repositoryOwner = payload.repository_owner;
  const repositoryOwnerId = payload.repository_owner_id;
  const workflowRef = payload.workflow_ref;
  const workflowSha = payload.workflow_sha;
  const ref = payload.ref;
  const sourceCommitSha = payload.sha;
  const eventName = payload.event_name;
  const refType = payload.ref_type;
  const environment = payload.environment;
  const runId = payload.run_id;
  const runAttempt = payload.run_attempt;
  const tokenId = payload.jti;
  const subject = payload.sub;

  if (!nonEmptyString(repository) ||
      !nonEmptyString(repositoryId) ||
      !nonEmptyString(repositoryOwner) ||
      !nonEmptyString(repositoryOwnerId) ||
      !nonEmptyString(workflowRef) ||
      !nonEmptyString(workflowSha) ||
      !nonEmptyString(ref) ||
      !nonEmptyString(sourceCommitSha) ||
      !nonEmptyString(eventName) ||
      !nonEmptyString(refType) ||
      !nonEmptyString(environment) ||
      !nonEmptyString(runId) ||
      !nonEmptyString(runAttempt) ||
      !nonEmptyString(tokenId) ||
      !nonEmptyString(subject) ||
      !positiveIntegerString(runId) ||
      runId.length > 19 ||
      BigInt(runId) > 9_223_372_036_854_775_807n ||
      !positiveIntegerString(runAttempt) ||
      runAttempt.length > 10 ||
      !Number.isSafeInteger(Number(runAttempt)) ||
      Number(runAttempt) > 2_147_483_647 ||
      tokenId.length > 256 ||
      !fullSha(workflowSha) ||
      !fullSha(sourceCommitSha)) {
    return { status: "blocked", reasonCode: "OIDC_CLAIMS_INVALID" };
  }

  if (repository !== policy.repository ||
      repositoryId !== policy.repositoryId ||
      repositoryOwner !== policy.repositoryOwner ||
      repositoryOwnerId !== policy.repositoryOwnerId ||
      workflowRef !== policy.workflowRef ||
      workflowSha !== policy.workflowSha ||
      ref !== policy.protectedRef ||
      sourceCommitSha !== policy.expectedSourceCommitSha ||
      eventName !== "push" ||
      refType !== "branch" ||
      environment !== policy.environment ||
      subject !== expectedSubject) {
    return { status: "blocked", reasonCode: "OIDC_IDENTITY_MISMATCH" };
  }

  return {
    status: "verified",
    identity: {
      issuer: GITHUB_ACTIONS_OIDC_ISSUER,
      audience: policy.audience,
      repository,
      repositoryId,
      repositoryOwner,
      repositoryOwnerId,
      workflowRef,
      workflowSha,
      ref,
      sourceCommitSha,
      eventName: "push",
      environment,
      runId,
      runAttempt: Number(runAttempt),
      tokenId,
      subject,
      builderIdentity: `github-actions://${repository}/${workflowRef}`,
      workflowRunUri: `https://github.com/${repository}/actions/runs/${runId}`
    }
  };
}
