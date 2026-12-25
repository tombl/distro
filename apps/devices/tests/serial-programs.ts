// Real serial programs: busybox microcom, socat, pyserial; DTR/RTS/break/errors; throughput.
import { boot } from "./boot.ts";
import { serialUsbDevice } from "../../../packages/lowland/src/guest/index.ts";
import { FakeSerialPort } from "../../../packages/lowland/test/fake-serial.ts";
const { agent, machine, sh } = await boot();
let sink = 0;
let flood = 0;
const port = new FakeSerialPort((data, port) => {
  sink += data.length;
  const t = new TextDecoder().decode(data);
  if (t.includes("ident")) port.send("fake board v1\r\n");
  if (t.includes("flood")) {
    const c = new Uint8Array(65536).fill(0x55);
    for (let i = 0; i < 256; i++) port.send(c);
  }
});
const att = await agent.attachUsb(serialUsbDevice(port));
await sh("i=0; until [ -c /dev/ttyACM0 ] || [ $i = 50 ]; do sleep 0.1; i=$((i+1)); done");
const step = async (n: string, s: string, t = 40000) => {
  console.log("---", n);
  console.log(await sh(s, t).catch((e) => "FAIL " + e.message));
  console.log(port.log.splice(0).join(", "));
};
await step("microcom", "(echo ident; sleep 1) | microcom -t 2000 -s 115200 /dev/ttyACM0 2>&1");
await step("socat", "(echo ident; sleep 1) | socat -t1 - /dev/ttyACM0,b115200,raw,echo=0 2>&1");
await step(
  "wrong baud",
  "(echo ident; sleep 1) | microcom -t 2000 -s 9600 /dev/ttyACM0 2>&1 | od -c | head -3",
);
port.input.dataCarrierDetect = true;
port.input.ringIndicator = true;
await agent.fs.writeTextFile(
  "/tmp/t.py",
  `
import serial, time
from serial.tools import list_ports
print([ (p.device, p.hwid, p.product) for p in list_ports.comports()])
s = serial.Serial('/dev/ttyACM0', 115200, timeout=2, parity='E', bytesize=7, stopbits=2)
time.sleep(.3)
print('cd', s.cd, 'ri', s.ri, 'dsr', s.dsr, 'cts', s.cts)
s.dtr = False; s.rts = True; s.dtr = True; s.rts = False
s.send_break(0.1)
s.write(b'ident\\n'); print(s.readline())
s.timeout = 0.2; print('timeouts', [s.read(1) for _ in range(3)]); s.timeout = 5
s.baudrate = 921600; s.baudrate = 115200
s.write(b'ident\\n'); print(s.readline())
`,
);
await step("pyserial", "python3 /tmp/t.py 2>&1");
port.fail("ParityError");
setTimeout(() => port.fail("BreakError"), 300);
await step(
  "after line errors",
  "(sleep 1; echo ident; sleep 1) | socat -t1 - /dev/ttyACM0,b115200,raw,echo=0 2>&1",
);
await step(
  "in 16 MiB",
  "stty -F /dev/ttyACM0 raw -echo; exec 3<>/dev/ttyACM0; echo flood >&3; time head -c 16777216 <&3 | md5sum",
);
console.log(await sh("head -c 16777216 /dev/zero | tr '\\0' U | md5sum"));
sink = 0;
await step(
  "out 16 MiB",
  "stty -F /dev/ttyACM0 raw -echo; time dd if=/dev/zero of=/dev/ttyACM0 bs=64k count=256 2>&1; sleep 0.5",
);
console.log("host got", sink);
await att.detach();
console.log(await sh("sleep 0.5; ls /dev/ttyACM0; dmesg | grep -v unlink | grep -v 104 | tail -5"));
machine.close();
await machine.closed;
