import { ApiError, guardedJobRole } from "@/lib/api";

/**
 * Marking cutting complete has been switched off: pieces can be added to a
 * bale at any time. The route stays so that a phone app which still shows
 * the button gets a plain explanation, not a "not found".
 */
export const POST = guardedJobRole(["Bale Custodian"], async () => {
  throw new ApiError("Marking cutting complete has been removed. You can keep adding pieces.", 422);
});
