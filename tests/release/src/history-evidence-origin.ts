import { isMeetingEvidenceOrigin } from "./mr-phone-origin.ts";
import { blocked, PACKAGED_BASE_URL_DEFAULT } from "./release-env.ts";

/** All fixture reads, routes and writes stay inside the boundary's browser origin. */
export function historyEvidenceOrigin(
  candidate = process.env["KM_RELEASE_BASE_URL"] ?? PACKAGED_BASE_URL_DEFAULT,
) {
  if (!isMeetingEvidenceOrigin(candidate))
    throw blocked("History needs the isolated packaged origin");
  return new URL(candidate).origin;
}
