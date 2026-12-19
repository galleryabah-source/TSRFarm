# Phase 6.1.20 — ESP32 Machine Authentication Design

**Status:** design-only proposal. No schema, API, firmware, or production changes.
**Baseline:** tenant-owned device registry and human-operated OIDC + device-credential flow in migrations 0014–0016.

## 1. Security boundary

An ESP32 is a tenant-owned machine principal, not a human user. It must not receive a human OIDC account, tenant membership, or broad tenant role.

Keep the current human sync path unchanged: human access token + active tenant membership + enrolled shared-device credential. Device identity is resolved by the server, never trusted from request JSON.

Create a separate machine path: per-device asymmetric key pair, proof-of-possession signature on every authenticated request, server-side tenant/device status and capability authorization, and machine telemetry provenance distinct from human observer identity.

**Recommended protocol for review:** HTTPS (TLS 1.2 minimum; TLS 1.3 preferred) plus Ed25519 request signing. Generate the private key on the device and keep it in a hardware-backed secure element where the selected ESP32 hardware supports it. The API stores the public key only. This is a proposal, not an implementation commitment.

## 1.1 Hardware baseline — existing TSRFARM BOM

The previously prepared TSRFARM IoT BOM names **ESP32 DevKit V1** as the controller board. No secure element or hardware security module is listed. This is the current design baseline, not proof of the exact module SKU, silicon revision, or flash configuration fitted to the physical board.

Consequences for this design:

- Do not describe the baseline DevKit V1 as having a secure element. The ATECC608A integration documented by Espressif is associated with ESP-WROOM-32SE; it must not be assumed to exist on an ordinary DevKit V1 board.
- Keep Ed25519 as a candidate only. It is not yet a validated choice for the exact ESP-IDF toolchain and firmware target. Run a reproducible compatibility spike that builds and tests signing, verification, key generation, raw-message handling, memory footprint, and latency on the actual board.
- Compare a supported software ECDSA P-256 implementation with an Ed25519 library during that spike. Hardware ECDSA acceleration must not be assumed: availability depends on the exact ESP32 silicon capabilities/revision and eFuse provisioning.
- ESP32 Secure Boot and Flash Encryption are separate controls. Espressif documents that production Flash Encryption uses eFuse-backed keys and that Release-mode enablement constrains later flashing/update workflows. Treat any eFuse burn as a separately approved manufacturing operation after recovery and OTA procedures are proven; never run it during a development spike.
- Until the physical board/module and silicon revision are recorded, private-key protection is classified as **software-held / physical extraction risk unresolved**. Do not claim hardware-backed key isolation or hardware attestation.

Hardware acceptance evidence must record board marking, module marking (for example, the exact ESP32-WROOM variant), silicon revision, flash size, ESP-IDF version, enabled crypto backend, and the test binary's measured flash/RAM/latency. If a secure element is later added, its exact part number, provisioning flow, and signing API become separate BOM and acceptance items.

## 2. Threat model and residual risk

The design must resist body-based device/tenant spoofing, captured-request replay, cross-tenant key reuse, use after revocation, and one device reading another device's data.

Residual risks remain: physical access may permit firmware replacement, debug-port access, or key extraction when the selected board lacks effective key isolation; a compromised valid device can submit false sensor readings; cryptographic identity does not prove sensor calibration or physical installation.

Do not claim hardware attestation unless secure boot, measured firmware, and server-side attestation verification are implemented and tested end to end.

## 3. Provisioning lifecycle

1. Owner/admin creates a pending tenant-owned ESP32 device record.
2. Device generates its key pair locally. Private key must never be sent to the API, installer, serial console, or logs.
3. Control plane creates a short-lived, single-use challenge bound to tenant, device, expected key fingerprint, expiry, and audit context.
4. Installer transfers the challenge through a local provisioning interface; never place long-lived credentials in QR URLs, chat, or logs.
5. Device signs a server-provided nonce and the complete provisioning transcript.
6. API verifies signature, challenge expiry, single-use state, tenant/device binding, and proof of possession. Challenge consumption and key activation occur atomically.
7. Owner/admin can rotate or revoke the device key. Lost hardware is revoked; replacement is a new enrollment, not silent reactivation.

The existing administrator-mediated enrollment-code flow for shared mobile/tablet devices is not a sufficient ESP32 machine proof. Current ESP32 activation must remain blocked with MACHINE_DEVICE_FLOW_NOT_AVAILABLE until this separate flow is implemented and reviewed.

## 4. Request signing and replay protection

Every machine request uses HTTPS and carries a device selector, key ID, timestamp, unique nonce, and signature. The selector is not authentication evidence.

Versioned canonical signing input (exact bytes must be frozen in the implementation ADR):

    TSRFARM-MACHINE-REQUEST-V1
    HTTP_METHOD
    CANONICAL_PATH_AND_QUERY
    SHA256_BODY_HEX
    TIMESTAMP_UNIX_SECONDS
    NONCE_BASE64URL
    KEY_ID

Requirements:
- Ed25519 signature verified against the active public key registered for that tenant/device.
- Canonicalization is byte-for-byte specified; reject ambiguous path encodings, duplicate security headers, invalid UTF-8, and unsupported content encodings.
- Verify the digest against exact raw request bytes, not parsed-and-reserialized JSON. Add bounded raw-body capture before JSON parsing if required by Fastify.
- Timestamp freshness window is chosen from measured ESP32 clock drift; reject stale and implausibly future requests.
- Atomically claim a nonce under a unique key (tenant_id, device_id, nonce_hash) and retain it for at least the accepted timestamp window plus an operational margin.
- Concurrent replay attempts must have exactly one winner.
- Rate-limit failed verification; do not trust forwarded IP headers unless proxy trust is separately approved.
- Unauthenticated errors must not disclose whether a tenant, device, or key ID exists.

## 5. Authorization after authentication

A valid signature proves key possession, not permission for every operation. The API must additionally check:
- Device and key are active and belong to the route tenant.
- Key is not expired/revoked.
- Requested capability is explicitly granted.
- Target farm, plot, sensor, and controller are tenant-consistent and within the device's assigned resource scope.
- Tenant/device identity is injected from the verified database record, never accepted from the body.

Proposed initial capabilities (not yet approved): telemetry:write, telemetry:read:self, irrigation:command:read, irrigation:command:ack.

No default farm administration, arbitrary tenant reads, identity management, bootstrap administration, or command creation. Machine telemetry must not fabricate observer_id; retain separate human and machine provenance when both are involved.

## 6. Irrigation actuation is a separate safety gate

Machine authentication alone does not authorize remote actuation. Command creation remains a human/control-plane action with explicit actor and audit evidence. A future command record needs tenant/device/actuator binding, an allowlisted action enum, idempotency key, monotonic version, issue/expiry times, acknowledgement, and an auditable execution result.

Firmware must enforce local maximum run duration, cooldown/water limits, safe relay default, sensor-fault behavior, watchdog recovery, and physical manual override/emergency stop. Network loss, invalid signature, expired command, or power recovery must not cause new irrigation activation or replay. Cloud commands must never bypass local interlocks.

Initial machine rollout should be telemetry and device-health only. Irrigation command execution remains disabled until its independent safety gate passes.

## 7. Key lifecycle and data model proposal

Use a unique key pair per physical device; never share fleet-wide private keys. Prefer hardware-backed storage, secure boot, flash encryption, and disabled production debug interfaces where supported. Define key states pending, active, revoked; rotation must prove possession of the new key and atomically activate it while revoking the old key. Any overlap requires explicit short-lived policy and audit.

Candidate tables for a later migration:
- sync_device_public_keys: ID, tenant/device composite FK, algorithm, public key bytes, fingerprint, state, lifecycle timestamps, and provisioning/rotation audit references.
- sync_device_nonces: tenant/device composite FK, nonce hash, accepted/expiry timestamps, unique (tenant_id, device_id, nonce_hash), bounded retention.
- Machine telemetry provenance: dedicated verified-device reference or a reviewed extension to an existing ingestion record; never overload human observer identity.

No migration is included in this design phase. Never store private keys or reusable shared secrets in PostgreSQL.

## 8. Firmware security requirements

Before production firmware:
- Exact ESP32 variant and secure boot/flash encryption support reviewed.
- Secure element decision recorded against the actual BOM; no assumed hardware feature.
- TLS certificate and hostname validation enabled; no insecure TLS mode or trust-all CA.
- Trust-root update and clock-bootstrap strategy defined.
- Bounded retries with jitter, offline queue limits, and monotonic local telemetry sequence.
- Signed firmware updates, rollback policy, watchdog, brownout recovery, and safe relay state.
- Secrets excluded from serial logs, crash dumps, Git, and public firmware artifacts.
- Hardware-in-loop tests for power/network loss, sensor faults, reset, and stuck relay.

## 9. Required acceptance tests

**API/crypto:** valid signature; altered method/path/query/body rejected; raw-body digest exactness; duplicate nonce under concurrency; timestamp boundaries; unknown/revoked/expired key; cross-tenant key; duplicate auth headers; malformed signature; oversized request.

**Authorization:** only explicit telemetry capability permits writes; device cannot read another device; machine cannot access human bootstrap/identity/membership/device-admin endpoints; farm/plot/sensor mismatch denied; revoked device cannot submit queued telemetry or retrieve commands.

**Firmware/physical:** invalid/expired command never actuates; local runtime ceiling holds offline; reset does not replay command; network loss leaves relay safe; manual override wins; secure boot/key storage verified on selected hardware.

## 10. Decisions required before implementation

| Decision | Direction | State |
|---|---|---|
| Signature | Ed25519 | Proposed |
| Private-key storage | Hardware-backed secure element where supported | Proposed |
| Timestamp window | Derived from measured clock drift | Open |
| Nonce retention | Timestamp window + margin | Open |
| Initial capability | Telemetry/device health only | Proposed |
| Device farm/plot scope | Explicit assignment | Owner decision |
| Key lifetime/rotation | Based on field servicing model | Open |
| Hardware attestation | No claim without end-to-end proof | Guardrail |
| Irrigation command execution | Separate safety gate | Not authorized |

## 11. Implementation sequence after approval

1. Confirm exact ESP32 board/variant and secure element choice.
2. Approve protocol, canonicalization, timestamp, nonce, and key-rotation policy.
3. Implement isolated schema migration and RLS/replay tests.
4. Implement machine middleware without requiring a human OIDC actor.
5. Add telemetry-only ingestion with strict resource/capability checks.
6. Add owner/admin key provisioning, rotation, revocation, and audit.
7. Implement secure firmware and local fail-safe behavior.
8. Run API, PostgreSQL, replay/concurrency, hardware-in-loop, and field-staging tests.
9. Keep actuator execution disabled until separate approval and safety evidence.

**Disposition:** design proposal only. ESP32 activation remains blocked. No firmware, migration, device record, key material, production database, deployment, or physical actuation is changed.
