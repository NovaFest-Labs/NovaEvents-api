import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import os from "os";
import path from "path";
import fs from "fs";
import { EventEmitter } from "node:events";
import type { ClientRequest, IncomingMessage } from "node:http";

const { mockLookup, mockRequest } = vi.hoisted(() => ({
  mockLookup: vi.fn(),
  mockRequest: vi.fn(),
}));
vi.mock("node:dns/promises", () => ({ lookup: mockLookup }));
vi.mock("node:https", () => ({ request: mockRequest }));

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
  WebhookUrlValidationError,
} from "./webhookService";

beforeEach(() => {
  _resetDbForTests();
  fs.rmSync(TEST_DB_PATH, { force: true });
  mockRequest.mockReset();
  mockLookup.mockReset().mockResolvedValue([
    { address: "93.184.216.34", family: 4 },
  ]);
});

afterEach(() => {
  _resetDbForTests();
  fs.rmSync(TEST_DB_PATH, { force: true });
  vi.restoreAllMocks();
});

describe("registerWebhook / getWebhook (#97)", () => {
  it("registers a webhook and returns a secret", async () => {
    const { secret } = await registerWebhook(1, "https://example.com/hook");
    expect(typeof secret).toBe("string");
    expect(secret.length).toBeGreaterThan(0);
  });

  it("retrieves the registered URL", async () => {
    await registerWebhook(1, "https://example.com/hook");
    const record = getWebhook(1);
    expect(record).not.toBeNull();
    expect(record!.url).toBe("https://example.com/hook");
  });

  it("returns null when no webhook is registered", () => {
    expect(getWebhook(999)).toBeNull();
  });

  it("replacing a webhook issues a new secret", async () => {
    const { secret: first } = await registerWebhook(1, "https://example.com/hook");
    const { secret: second } = await registerWebhook(1, "https://example.com/hook2");
    expect(second).not.toBe(first);
    expect(getWebhook(1)!.url).toBe("https://example.com/hook2");
  });

  it("rejects a URL that resolves to a private address", async () => {
    mockLookup.mockResolvedValueOnce([
      { address: "10.1.2.3", family: 4 },
    ]);

    await expect(
      registerWebhook(1, "https://internal.example/hook")
    ).rejects.toBeInstanceOf(WebhookUrlValidationError);
    expect(getWebhook(1)).toBeNull();
  });

  it("rejects loopback IPv6 URL literals", async () => {
    await expect(
      registerWebhook(1, "https://[::1]/hook")
    ).rejects.toBeInstanceOf(WebhookUrlValidationError);
    expect(mockLookup).not.toHaveBeenCalled();
  });

  it("rejects a hostname with both public and private DNS answers", async () => {
    mockLookup.mockResolvedValueOnce([
      { address: "93.184.216.34", family: 4 },
      { address: "127.0.0.1", family: 4 },
    ]);

    await expect(
      registerWebhook(1, "https://mixed.example/hook")
    ).rejects.toBeInstanceOf(WebhookUrlValidationError);
    expect(getWebhook(1)).toBeNull();
  });

  it("rejects hostnames resolving to private IPv6 addresses", async () => {
    mockLookup.mockResolvedValueOnce([{ address: "fc00::1", family: 6 }]);

    await expect(
      registerWebhook(1, "https://internal-v6.example/hook")
    ).rejects.toBeInstanceOf(WebhookUrlValidationError);
  });

  it("rejects non-HTTPS URLs and credentials", async () => {
    await expect(
      registerWebhook(1, "http://example.com/hook")
    ).rejects.toBeInstanceOf(WebhookUrlValidationError);
    await expect(
      registerWebhook(1, "https://user:pass@example.com/hook")
    ).rejects.toBeInstanceOf(WebhookUrlValidationError);
  });
});

describe("deleteWebhook (#97)", () => {
  it("removes a registered webhook", async () => {
    await registerWebhook(1, "https://example.com/hook");
    deleteWebhook(1);
    expect(getWebhook(1)).toBeNull();
  });

  it("is a no-op when no webhook exists", () => {
    expect(() => deleteWebhook(999)).not.toThrow();
  });
});

describe("signWebhookPayload / verifyWebhookSignature (#97)", () => {
  it("produces a sha256= prefixed signature", async () => {
    const { secret } = await registerWebhook(1, "https://example.com/hook");
    const sig = signWebhookPayload(secret, '{"event_id":1}');
    expect(sig.startsWith("sha256=")).toBe(true);
  });

  it("verifies a valid signature", async () => {
    const { secret } = await registerWebhook(1, "https://example.com/hook");
    const body = '{"event_id":1,"ticket_id":5}';
    const sig = signWebhookPayload(secret, body);
    expect(verifyWebhookSignature(secret, body, sig)).toBe(true);
  });

  it("rejects a tampered body", async () => {
    const { secret } = await registerWebhook(1, "https://example.com/hook");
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

  it("pins the POST to a validated public IP with a valid signature", async () => {
    await registerWebhook(1, "https://example.com/hook");
    const webhook = getWebhook(1)!;
    const requestSpy = mockHttpsRequest(200);

    await deliverWebhook(1, {
      event_id: 1,
      ticket_id: 5,
      buyer_address: "GABC",
      timestamp: 1720000000000,
    });

    expect(requestSpy).toHaveBeenCalledOnce();
    const [url, options] = requestSpy.mock.calls[0];
    expect(url).toBeInstanceOf(URL);
    expect((options?.headers as Record<string, string>)["Content-Type"]).toBe("application/json");

    const signature = (options?.headers as Record<string, string>)[
      "X-NovaEvents-Signature"
    ];
    expect(
      verifyWebhookSignature(
        webhook.secret,
        JSON.stringify({
          event_id: 1,
          ticket_id: 5,
          buyer_address: "GABC",
          timestamp: 1720000000000,
        }),
        signature
      )
    ).toBe(true);
    expect(options?.lookup).toBeTypeOf("function");
  });

  it("does not throw when the webhook URL returns a non-2xx status", async () => {
    await registerWebhook(1, "https://example.com/hook");
    mockHttpsRequest(500);
    await expect(
      deliverWebhook(1, { event_id: 1, ticket_id: 5, buyer_address: "GABC", timestamp: Date.now() })
    ).resolves.not.toThrow();
  });

  it("does not make a second request when the endpoint responds with a redirect", async () => {
    await registerWebhook(1, "https://example.com/hook");
    const requestSpy = mockHttpsRequest(302);
    await expect(
      deliverWebhook(1, { event_id: 1, ticket_id: 5, buyer_address: "GABC", timestamp: Date.now() })
    ).resolves.not.toThrow();
    expect(requestSpy).toHaveBeenCalledOnce();
  });

  it("blocks delivery if DNS changes to a private address", async () => {
    await registerWebhook(1, "https://example.com/hook");
    mockLookup.mockResolvedValueOnce([
      { address: "169.254.169.254", family: 4 },
    ]);
    await deliverWebhook(1, {
      event_id: 1,
      ticket_id: 5,
      buyer_address: "GABC",
      timestamp: Date.now(),
    });

    expect(mockRequest).not.toHaveBeenCalled();
  });
});

function mockHttpsRequest(statusCode: number) {
  const response = Object.assign(new EventEmitter(), {
    statusCode,
    resume() {
      queueMicrotask(() => response.emit("end"));
      return response;
    },
  }) as unknown as IncomingMessage;
  const request = Object.assign(new EventEmitter(), {
    end() {
      return request;
    },
    setTimeout() {
      return request;
    },
    destroy() {
      return request;
    },
  }) as unknown as ClientRequest;

  mockRequest.mockImplementation((_url, _options, callback) => {
    queueMicrotask(() => callback(response));
    return request;
  });
  return mockRequest;
}
