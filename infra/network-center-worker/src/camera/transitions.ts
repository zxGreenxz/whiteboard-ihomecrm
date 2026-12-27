import type { CameraProbe } from "./types.js";
import type { CameraDeviceEvent } from "../cameraApiTypes.js";

/** Small per-recorder cache. Only committed outbox entries change it. SQL owns dedup across restarts. */
export class CameraTransitions {
  private offline = false;
  private readonly lost = new Set<number>();
  private readonly actions = new Map<number, "Start" | "Stop">();

  changed(probe: CameraProbe): boolean {
    if (probe.status === "OFFLINE") return !this.offline;
    if (probe.status !== "ONLINE") return false;
    return this.offline || probe.channels.some(({ channel, state }) =>
      (state === "DISCONNECTED" && !this.lost.has(channel)) || (state === "CONNECTED" && this.lost.has(channel)));
  }

  remember(snapshot: CameraProbe): void {
    if (snapshot.status === "OFFLINE") this.offline = true;
    // UNKNOWN, auth failure, empty input and recorder loss are never a camera recovery.
    if (snapshot.status !== "ONLINE") return;
    this.offline = false;
    for (const { channel, state } of snapshot.channels) {
      if (state !== "CONNECTED" && state !== "DISCONNECTED") continue;
      if (state === "DISCONNECTED") this.lost.add(channel);
      else this.lost.delete(channel);
      if (this.actions.get(channel) !== (state === "CONNECTED" ? "Stop" : "Start")) this.actions.delete(channel);
    }
  }

  repeated(event: CameraDeviceEvent): boolean {
    return event.code === "VideoLoss" && event.channel !== null && this.actions.get(event.channel) === event.action;
  }

  rememberEvent(event: CameraDeviceEvent): void {
    if (event.code !== "VideoLoss" || event.channel === null || event.action === "Pulse") return;
    this.actions.set(event.channel, event.action);
    if (event.action === "Start") this.lost.add(event.channel);
    else this.lost.delete(event.channel);
  }
}
