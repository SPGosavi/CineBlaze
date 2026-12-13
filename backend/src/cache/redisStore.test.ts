import { describe, it, expect } from "vitest";
import { buildRedisOptions, normalizeRedisUrl } from "./redisStore.js";
import { normalizePemEnv } from "../config.js";

describe("normalizeRedisUrl", () => {
  it("converts valkeys:// and valkey:// schemes to rediss:// and redis://", () => {
    expect(normalizeRedisUrl("valkeys://default:pass@host:1234")).toBe(
      "rediss://default:pass@host:1234"
    );
    expect(normalizeRedisUrl("valkey://default:pass@host:1234")).toBe(
      "redis://default:pass@host:1234"
    );
  });

  it("leaves redis:// and rediss:// schemes unchanged while trimming", () => {
    expect(normalizeRedisUrl("  rediss://default:pass@host:6379  ")).toBe(
      "rediss://default:pass@host:6379"
    );
    expect(normalizeRedisUrl("redis://localhost:6379")).toBe(
      "redis://localhost:6379"
    );
  });
});

describe("buildRedisOptions", () => {
  const samplePem =
    "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----";

  it("omits tls when no CA certificate is provided", () => {
    const opts = buildRedisOptions("rediss://default:pass@host:1234", null);
    expect(opts.tls).toBeUndefined();
  });

  it("attaches tls.ca when CA certificate is provided for rediss:// or valkeys://", () => {
    const opts = buildRedisOptions(
      "valkeys://default:pass@host:1234",
      samplePem
    );
    expect(opts.tls).toEqual({
      ca: [samplePem],
      rejectUnauthorized: true,
    });
  });

  it("does not attach tls for plaintext redis:// or valkey:// URLs", () => {
    const opts = buildRedisOptions("redis://localhost:6379", samplePem);
    expect(opts.tls).toBeUndefined();
  });
});

describe("normalizePemEnv", () => {
  it("returns null for empty or whitespace-only values", () => {
    expect(normalizePemEnv(undefined)).toBeNull();
    expect(normalizePemEnv("   ")).toBeNull();
  });

  it("preserves raw multiline PEM and unescapes \\n-escaped PEM", () => {
    const multiline =
      "-----BEGIN CERTIFICATE-----\nABC\n-----END CERTIFICATE-----";
    expect(normalizePemEnv(multiline)).toBe(multiline);

    const escaped =
      "-----BEGIN CERTIFICATE-----\\nABC\\n-----END CERTIFICATE-----";
    expect(normalizePemEnv(escaped)).toBe(multiline);
  });

  it("decodes base64-encoded PEM certificates", () => {
    const pem = "-----BEGIN CERTIFICATE-----\nABC\n-----END CERTIFICATE-----";
    const b64 = Buffer.from(pem, "utf8").toString("base64");
    expect(normalizePemEnv(b64)).toBe(pem);
  });
});
