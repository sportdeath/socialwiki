import { describe, expect, it, vi } from "vitest";
import { installResolutionChild } from "../src/bridges/resolution/child";
import { connectDocuments } from "./tool-documents";
import type { DocumentResolver, ResolvedDocument } from "../src/bridges/resolution/shared";

describe("the resolution bridge", () => {
  it("keeps concurrent responses with their requests", async () => {
    const pending = new Map<string, (document: ResolvedDocument) => void>();
    const upstream: DocumentResolver = (src) => new Promise((resolve) => pending.set(src, resolve));
    const { client } = connectDocuments(upstream);
    const resolve = installResolutionChild(client);

    const first = resolve("first");
    const second = resolve("second");
    const firstDocument = {
      srcdoc: "<p>first</p>",
      query: "?/first",
    };
    const secondDocument = {
      srcdoc: "<p>second</p>",
      query: "?/second",
    };

    await vi.waitFor(() => {
      expect(new Set(pending.keys())).toEqual(new Set(["first", "second"]));
    });
    pending.get("second")!(secondDocument);
    pending.get("first")!(firstDocument);
    await expect(first).resolves.toEqual(firstDocument);
    await expect(second).resolves.toEqual(secondDocument);
  });

  it("returns errors and propagates cancellation to the resolver", async () => {
    let providerSignal: AbortSignal | undefined;
    const upstream: DocumentResolver = async (src, signal) => {
      providerSignal = signal;
      if (src === "missing") throw new Error("Document not found");
      return new Promise(() => {});
    };
    const { client } = connectDocuments(upstream);
    const resolve = installResolutionChild(client);

    await expect(resolve("missing")).rejects.toThrow("Document not found");

    const controller = new AbortController();
    providerSignal = undefined;
    const request = resolve("slow", controller.signal);
    await vi.waitFor(() => expect(providerSignal).toBeDefined());
    controller.abort();
    await expect(request).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(providerSignal?.aborted).toBe(true));
  });
});
