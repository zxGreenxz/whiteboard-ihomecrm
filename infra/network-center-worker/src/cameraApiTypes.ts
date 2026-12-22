import { z } from "zod";
import type { CameraSnapshot } from "./camera/types.js";

export const cameraConnectionSchema = z.object({
  recorderId: z.uuid(), connectionId: z.uuid(), organizationId: z.uuid(), buildingId: z.uuid(),
  displayName: z.string().min(1).max(255), endpoint: z.string().url(),
  credentialRef: z.string().min(1).max(255), channelCount: z.number().int().min(1).max(256),
  pollIntervalSeconds: z.number().int().min(30).max(3600),
  connectTimeoutMs: z.number().int().min(1000).max(30000),
  // Absent from a database older than the vendor field. Kept as free text so one
  // recorder with a vendor this build does not know cannot reject the whole list.
  vendor: z.string().min(1).max(64).optional(),
});
export type CameraConnection = z.infer<typeof cameraConnectionSchema>;
export interface CameraDeviceEvent {
  eventKey: string;
  code: string;
  action: "Start" | "Stop" | "Pulse";
  channel: number | null;
  observedAt: string;
}
export type CameraIngest = Omit<CameraSnapshot, "eventCoverage"> & {
  recorderId: string;
  connectionId: string;
  eventCoverage: "STATE_POLLING_ONLY" | "EVENT_STREAM";
  events: CameraDeviceEvent[];
};
/** One answer per item, in the order sent. `code` is the SQLSTATE, or why the item was not tried. */
export const cameraIngestResultSchema = z.discriminatedUnion("accepted", [
  z.object({ accepted: z.literal(true) }),
  z.object({ accepted: z.literal(false), code: z.string().min(1).max(64) }),
]);
export type CameraIngestResult = z.infer<typeof cameraIngestResultSchema>;
export interface CameraWorkerApi {
  listCameraConnections(): Promise<CameraConnection[]>;
  /** Every item is stored or refused on its own. Rejects only when the request as a whole failed. */
  ingestCameraBatch(items: CameraIngest[]): Promise<CameraIngestResult[]>;
}
