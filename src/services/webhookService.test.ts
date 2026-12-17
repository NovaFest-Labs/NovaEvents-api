import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import os from "os";
import path from "path";
import fs from "fs";

const TEST_DB_PATH = path.join(os.tmpdir(), `novaevents-webhook-test-${process.pid}.db`);
process.env.INDEX_DB_PATH = TEST_DB_PATH;

vi.mock("../lib/logger", () => ({ logger: { error: vi.fn(), info: vi.fn() } }));

import { _resetDbForTests } from "../lib/db";
import {
  registerWebhook,
  getWebhook,
  deleteWebhook,
  signWebhookPayload,
  verifyWebhookSignature,
  deliverWebhook,
} from "./webhookService";

beforeEach(() => {
  _resetDbForTests();
  fs.rmSync(TEST_DB_PATH, { force: true });
});

afterEach(() => {
  _resetDbForTests();
  fs.rmSync(TEST_DB_PATH, { force: true });
});

describe("registerWebhook / getWebhook (#97)", () => {
  it("registers a webhook and returns a secret", () => {
    const { secret } = registerWebhook(1, "https://example.com/hook");
    expect(typeof secret).toBe("string");
    expect(secret.length).toBeGreaterThan(0);
  });

  it("retrieves the registered URL", () => {
    registerWebhook(1, "https://example.com/hook");
    const record = getWebhook(1);
    expect(record).not.toBeNull();
    expect(record!.url).toBe("https://example.com/hook");
  });

  it("returns null when no webhook is registered", () => {
    expect(getWebhook(999)).toBeNull();
  });

  it("replacing a webhook issues a new secret", () => {
    const { secret: first } = registerWebhook(1, "https://example.com/hook");
    const { secret: second } = registerWebhook(1, "https://example.com/hook2");
    expect(second).not.toBe(first);
    expect(getWebhook(1)!.url).toBe("https://example.com/hook2");
  });
});

describe("deleteWebhook (#97)", () => {
  it("removes the registered webhook", () => {
    registerWebhook(1, "https://example.com/hook");
    deleteWebhook(1);
    expect(getWebhook(1)).toBeNull();
  });

  it("is a no-op when no webhook exists", () => {
    expect(() => deleteWebhook(999)).not.toThrow();
  });
});

describe("signWebhookPayload / verifyWebhookSignature (#97)", () => {
  it("produces a sha256= prefixed signature", () => {
    const { secret } = registerWebhook(1, "https://example.com/hook");
    const sig = signWebhookPayload(secret, '{"event_id":1}');
    expect(sig.startsWith("sha256=")).toBe(true);
  });

  it("verifies a valid signature", () => {
    const { secret } = registerWebhook(1, "https://example.com/hook");
    const body = '{"event_id":1,"ticket_id":5}';
    const sig = signWebhookPayload(secret, body);
    expect(verifyWebhookSignature(secret, body, sig)).toBe(true);
  });

  it("rejects a tampered body", () => {
    const { secret } = registerWebhook(1, "https://example.com/hook");
    const sig = signWebhookPayload(secret, '{"event_id":1}');
    expect(verifyWebhookSignature(secret, '{"event_id":2}', sig)).toBe(false);
  });
});

describe("deliverWebhook (#97)", () => {
  it("does nothing when no webhook is registered", async () => {
    await expect(
      deliverWebhook(999, { event_id: 999, ticket_id: 1, buyer_address: "GABC", timestamp: Date.now() })
    ).resolves.not.toThrow();
  });

  it("fires a POST to the registered URL with a valid signature", async () => {
    registerWebhook(1, "https://example.com/hook");
    const webhook = getWebhook(1)!;

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(null, { status: 200 })
    );

    await deliverWebhook(1, {
      event_id: 1,
      ticket_id: 5,
      buyer_address: "GABC",
      timestamp: 1720000000000,
    });

    expect(fetchSpy).toHaveBeenCalledOnce();
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://example.com/hook");
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");

    const sig = (init.headers as Record<string, string>)["X-NovaEvents-Signature"];
    expect(verifyWebhookSignature(webhook.secret, init.body as string, sig)).toBe(true);

    fetchSpy.mockRestore();
  });

  it("does not throw when the webhook URL returns a non-2xx status", async () => {
    registerWebhook(1, "https://example.com/hook");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(null, { status: 500 })
    );
    await expect(
      deliverWebhook(1, { event_id: 1, ticket_id: 5, buyer_address: "GABC", timestamp: Date.now() })
    ).resolves.not.toThrow();
    fetchSpy.mockRestore();
  });

  it("does not throw when the fetch itself fails", async () => {
    registerWebhook(1, "https://example.com/hook");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("network error"));
    await expect(
      deliverWebhook(1, { event_id: 1, ticket_id: 5, buyer_address: "GABC", timestamp: Date.now() })
    ).resolves.not.toThrow();
    fetchSpy.mockRestore();
  });
});
