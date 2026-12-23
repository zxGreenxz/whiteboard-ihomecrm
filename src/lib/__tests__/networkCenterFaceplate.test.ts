import { describe, expect, it } from "vitest";

import type { InterfaceRecord } from "@/lib/network-center/contracts";
import { describeFaceplate } from "@/lib/network-center/portFaceplate";

const port = (name: string, extra: Partial<InterfaceRecord> = {}): InterfaceRecord => ({
  id: name,
  name,
  role: "lan",
  status: "up",
  protected: false,
  rxMbps: 0,
  txMbps: 0,
  utilizationPercent: 0,
  errors: 0,
  discards: 0,
  ...extra,
});

const labels = (names: string[]) => describeFaceplate(names.map((name) => port(name))).ports.map((item) => item.label);

describe("network center router faceplate", () => {
  it("orders sockets the way they sit on the router, not the way the server lists them", () => {
    expect(labels(["sfp1", "ether10", "ether2", "ether1"])).toEqual(["1", "2", "10", "SFP1"]);
    expect(labels(["qsfp28-1-2", "qsfp28-1-1", "sfp28-2", "sfp-sfpplus1", "sfpplus3", "combo1", "ether1"])).toEqual([
      "1", "COMBO1", "SFP1", "SFP2", "SFP3", "QSFP1-1", "QSFP1-2",
    ]);
  });

  it("recognises a renamed port by its factory name, so a dead WAN never disappears", () => {
    const view = describeFaceplate([
      port("WAN", { key: "ether1", role: "wan", status: "down" }),
      port("LAN-T1", { key: "ether2" }),
      port("ether5", { key: "ether5" }),
      port("sfp1 · Uplink Aruba", { key: "sfp1", role: "uplink" }),
    ]);

    expect(view.ports.map(({ label, name, isUp }) => ({ label, name, isUp }))).toEqual([
      { label: "1", name: "WAN (ether1)", isUp: false },
      { label: "2", name: "LAN-T1 (ether2)", isUp: true },
      { label: "5", name: "ether5", isUp: true },
      { label: "SFP1", name: "sfp1 · Uplink Aruba", isUp: true },
    ]);
    expect(view.virtualCount).toBe(0);
  });

  it("does not draw a VLAN carried by a port as a second port", () => {
    const view = describeFaceplate(["ether1", "ether1.20", "ether1-vlan20", "sfp1-20"].map((name) => port(name, { key: name })));

    expect(view.ports.map((item) => item.name)).toEqual(["ether1"]);
    expect(view.virtualCount).toBe(3);
  });

  it("counts software interfaces instead of drawing them as sockets", () => {
    const view = describeFaceplate([
      port("ether1"),
      port("ether2", { status: "down" }),
      port("bridge-lan"),
      port("pppoe-out1"),
      port("vlan20", { status: "down" }),
    ]);

    expect(view.ports.map((item) => item.name)).toEqual(["ether1", "ether2"]);
    expect(view.upCount).toBe(1);
    expect(view.virtualCount).toBe(3);
  });

  it("shows every interface by name when the router renamed all of its ports", () => {
    const view = describeFaceplate([port("Tang 1"), port("Tang 2", { status: "down" })]);

    expect(view.ports.map((item) => item.label)).toEqual(["Tang 1", "Tang 2"]);
    expect(view.upCount).toBe(1);
    expect(view.virtualCount).toBe(0);
  });

  it("returns an empty faceplate for a router that has not reported yet", () => {
    expect(describeFaceplate([])).toEqual({ ports: [], upCount: 0, virtualCount: 0 });
  });
});
