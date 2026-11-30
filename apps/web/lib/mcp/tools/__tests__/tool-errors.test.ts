import { describe, expect, it } from "vitest";
import { z } from "zod";
import { toolErrorBody, toolErrorMessage } from "../../server";
import { ToolUserError } from "../types";

describe("toolErrorMessage", () => {
  it("passes a ToolUserError through verbatim", () => {
    expect(toolErrorMessage(new ToolUserError("No job found with id x"), "t-1")).toBe("No job found with id x");
  });
  it("reports bad arguments", () => {
    const err = z.object({ id: z.string().uuid() }).safeParse({ id: "nope" }).error;
    expect(toolErrorMessage(err, "t-1")).toMatch(/^Invalid arguments: /);
  });
  it("hides every other error behind the trace id", () => {
    const msg = toolErrorMessage(new Error('relation "secret_table" does not exist'), "t-42");
    expect(msg).toBe("Internal error (traceId t-42)");
    expect(toolErrorMessage("boom", "t-43")).toBe("Internal error (traceId t-43)");
  });
});

describe("toolErrorBody", () => {
  it("marks internal failures with code INTERNAL and the trace id, so callers can retry", () => {
    expect(toolErrorBody(new Error("connection terminated"), "t-7")).toEqual({
      error: "Internal error (traceId t-7)",
      code: "INTERNAL",
      traceId: "t-7",
    });
  });
  it("marks answers about the request as TOOL_ERROR / INVALID_ARGUMENTS", () => {
    expect(toolErrorBody(new ToolUserError("No visit found"), "t")).toEqual({ error: "No visit found", code: "TOOL_ERROR" });
    const err = z.object({ id: z.string().uuid() }).safeParse({ id: "nope" }).error;
    expect(toolErrorBody(err, "t").code).toBe("INVALID_ARGUMENTS");
  });
});
