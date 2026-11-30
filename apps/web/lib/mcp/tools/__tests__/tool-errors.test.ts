import { describe, expect, it } from "vitest";
import { z } from "zod";
import { toolErrorMessage } from "../../server";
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
