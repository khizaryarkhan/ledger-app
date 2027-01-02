import { describe, expect, it } from "vitest";
import { fileSections, machineCheck, otherMachine, textOf, type FileInfo } from "@/lib/dyeing/qtx-file";
import { readQtx, xyzOf } from "@/lib/dyeing/colour-reading";

// Written by a Datacolor SF600 (published test files of the color4j project). Its X, Y, Z are for shop light, which the file does not say.
const R = "29.848530,38.298271,42.042751,44.128567,46.493664,49.382412,52.466064,55.0,57.0,58.0,58.5,58.0,57.0,55.5,53.5,51.0,48.0,45.0,42.5,40.5,39.0,38.0,37.0,36.5,36.5,37.0,38.5,41.0,45.0,50.0,55.0,60.0,65.0,69.0,72.0,";
const block = (more = "") => `[STANDARD_DATA 0]\r\nSTD_NAME=Blue Nylon 33445\r\nSTD_DATETIME=1023373219,\r\nSTD_REFLPOINTS=35,\r\nSTD_REFLINTERVAL=10,\r\nSTD_REFLLOW=360,\r\nSTD_R=${R}\r\n${more}`;
const info = (more = "") => readQtx(block(more)).readings[0].info;

describe("what a file says besides its curve", () => {
  it("the day, the machine and its number, however the file writes them", () => {
    expect(info("STD_INST_TYPE=SpectraFlash SF600,\r\nSTD_INSTRUMENT_SERIAL_NO=1333,")).toMatchObject({ at: 1023373219, machine: "SpectraFlash SF600", serial: "1333", xyz: null, tolerance: null });
    expect(info("STD_MEASDLL_PARAMS=Instrument Name: Spectraflash 600,Manufacture:Datacolor,Model:SF600,Serial number:6120,UV-Filter%:UVINC ,")).toMatchObject({ machine: "Spectraflash 600", serial: "6120" });
  });
  it("what is not there is not made up", () => {
    expect(info()).toMatchObject({ machine: null, serial: null, xyz: null, tolerance: null });
    expect(info("STD_X=1,\r\nSTD_Y=,\r\nSTD_Z=2,").xyz).toBeNull();
    expect(readQtx(block().replace("1023373219", "0")).readings[0].info.at).toBeNull();
    expect(info("STD_TOL_VALUES=1.0,").tolerance).toBe("1.0");
  });
  it("two machines are two only when both are named", () => {
    const m = (machine: string | null, serial: string | null): FileInfo => ({ at: null, machine, serial, xyz: null, tolerance: null });
    expect(otherMachine(m("SF600", "1"), m("SF600", "2"))).toBe(true);
    expect(otherMachine(m("SF 600", "1"), m("sf600", "1"))).toBe(false);
    expect(otherMachine(m("SF600", null), m("Ci7800", null))).toBe(true);
    expect([otherMachine(m(null, null), m("SF600", "1")), otherMachine(undefined, m("SF600", "1"))]).toEqual([false, false]);
  });
});

describe("the machine's own figures", () => {
  const r = readQtx(block()).readings[0].r;
  it("finds the light they were worked out for", () => { expect(machineCheck(xyzOf(r) as [number, number, number], xyzOf(r), r)).toEqual({ light: "D65", off: 0 }); });
  it("says nothing is proved when no light fits, or when there are none", () => {
    expect(machineCheck([10, 90, 10], xyzOf(r), r)!.light).toBeNull();
    expect(machineCheck(null, xyzOf(r), r)).toBeNull();
  });
});

describe("everything in the file", () => {
  it("names what it knows, keeps the name of what it does not, and leaves out what is empty", () => {
    const s = fileSections(block("STD_TOL_PARAMS=,\r\nMILL_LOT=77\r\n[BATCH_DATA 0]\r\nSTD_NAME=Blue Nylon 33445\r\nBAT_NAME=Dip A\r\nBAT_PF_JUDGE=0,\r\n"));
    expect(s.map(x => x.title)).toEqual(["Standard", "Sample"]);
    expect(s[0].rows).toContainEqual({ label: "MILL_LOT", value: "77" }); expect(s[0].rows[0]).toEqual({ label: "Name", value: "Blue Nylon 33445" });
    expect(s[0].rows.some(x => x.label.startsWith("Tolerance"))).toBe(false);
    expect(s[1].rows).toEqual([{ label: "Belongs to standard", value: "Blue Nylon 33445" }, { label: "Name", value: "Dip A" }, { label: "BAT_PF_JUDGE", value: "0" }]);
  });
  it("reads the letters of old and new files", () => {
    const bytes = (...b: number[]) => new Uint8Array(b).buffer;
    expect(textOf(bytes(0x64, 0x2f, 0x38, 0xb0))).toBe("d/8°"); expect(textOf(bytes(0x38, 0xc2, 0xb0))).toBe("8°");
    expect(textOf(bytes(0xff, 0xfe, 0x41, 0x00))).toBe("A");
  });
});
