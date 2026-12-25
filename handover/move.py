import subprocess
N="packages/lowland/src/network/"
src=subprocess.check_output(["git","show","origin/main:"+N+"network.ts"],text=True).split("\n")
def r(a,b): return "\n".join(src[a-1:b])
SP="// SPDX-License-Identifier: MIT\n\n"
def w(name,*parts): open(N+name,"w").write("\n".join(parts).rstrip("\n")+"\n")

w("ethernet.ts", SP+'import { FixedArray, Struct, U16BE, U8 } from "../bytes/index.ts";\n',
  "export "+r(43,43)+"\n", "export "+r(45,45)+"\n", "export "+r(47,51))

w("arp.ts", SP+'''import { Bytes, Struct, U16BE, U32BE, U8 } from "../bytes/index.ts";
import type { MacAddress } from "../devices/net.ts";
import { EthernetHeader, EthernetType, Mac } from "./ethernet.ts";
import { GATEWAY_IP } from "./ip.ts";
''', r(53,63), '''
/** What ARP needs from the network that it runs on. */
interface ArpOptions {
  readonly mac_address: MacAddress;
  send(frame: Uint8Array): Promise<void>;
}

/** Tells guests the Ethernet address of the host. */
export function arp_endpoint({ mac_address, send }: ArpOptions) {''',
 r(547,579).replace("GATEWAY_MAC","mac_address").replace("gateway.send","send"),
 "\n  return { receive_arp };\n}")

w("udp.ts", SP+'''import { Bytes, Struct, U16BE } from "../bytes/index.ts";
import type { MacAddress } from "../devices/net.ts";
import {
  GATEWAY_ADDRESS,
  GATEWAY_IP,
  IpProtocol,
  ipv4_number,
  valid_port,
  type Attachment,
  type NetworkAddress,
  type ParsedIpPacket,
} from "./ip.ts";
''', r(35,36)+"\n", r(81,87), r(108,134), "export "+r(242,247), r(248,261), r(293,303),
 "export "+"\n".join(l[2:] for l in src[507:518]), '''
/** What UDP needs from the network that it runs on. */
interface UdpOptions {
  readonly attachments: ReadonlyMap<number, Attachment>;
  allocate_port(in_use: (port: number) => boolean): number;
  send_ip(
    destination_mac: MacAddress,
    source_ip: number,
    destination_ip: number,
    protocol: number,
    payload: Uint8Array,
  ): Promise<void>;
  receive_dns(guest: Attachment, datagram: ParsedUdpDatagram): Promise<void>;
}

/** The host's side of every UDP channel on one network. */
export function udp_endpoint({ attachments, allocate_port, send_ip, receive_dns }: UdpOptions) {''',
 r(418,418)+"\n", r(531,546), r(701,769), '''
  function close_udp_flows(guest?: Attachment) {
    for (const flow of udp_flows.values()) {
      if (guest && flow.guest !== guest) continue;
      flow.closed = true;
      udp_flows.delete(flow.key);
      flow.controller.close();
    }
  }

  return { receive_udp, connect_udp, close_udp_flows };
}''')

w("ipv4.ts", SP+'''import { Bytes, Struct, U16BE, U32BE, U8 } from "../bytes/index.ts";
import type { EthernetNetwork, EthernetPort, MacAddress } from "../devices/net.ts";
import { arp_endpoint } from "./arp.ts";
import { EthernetHeader, EthernetType } from "./ethernet.ts";
import { checksum, IpProtocol, type Attachment, type ParsedIpPacket } from "./ip.ts";
import { tcp_endpoint, type TcpSession } from "./tcp.ts";
import { udp_endpoint, type ParsedUdpDatagram } from "./udp.ts";
''', r(34,34), r(37,40)+"\n", r(65,80), r(221,241), r(262,292), '''/** What the host needs from the network that it runs on. */
interface Ipv4HostOptions {
  readonly attachments: ReadonlyMap<number, Attachment>;
  connectTcp(session: TcpSession): void | PromiseLike<void>;
  receive_dns(guest: Attachment, datagram: ParsedUdpDatagram): Promise<void>;
}

/** The host's end of a network: the gateway that guests send IPv4 packets to. */
export function ipv4_host(
  ethernet: EthernetNetwork,
  { attachments, connectTcp, receive_dns }: Ipv4HostOptions,
) {''', r(412,417), '''  const { receive_udp, connect_udp, close_udp_flows } = udp_endpoint({
    attachments,
    allocate_port,
    send_ip,
    receive_dns,
  });
  const { receive_arp } = arp_endpoint({
    mac_address: GATEWAY_MAC,
    send: (frame) => gateway.send(frame),
  });''', r(419,419), r(421,422)+"\n", r(425,507), r(581,699), '''
  /** Ends everything that `guest` has with the host. */
  function detach(error: Error, guest: Attachment) {
    abort_tcp_flows(error, guest);
    close_udp_flows(guest);
    for (const [key, reassembly] of ip_reassemblies) {
      if (reassembly.source === guest.ip) discard_ip_reassembly(key);
    }
  }

  function close(error: Error) {
    abort_tcp_flows(error);
    close_udp_flows();
    for (const key of ip_reassemblies.keys()) discard_ip_reassembly(key);
    gateway.close();
  }

  return { connect_tcp, connect_udp, send_ip, detach, close };
}''')

net=[ '''import {
  ethernetDevice,
  ethernetNetwork,
  type EthernetNetwork,
  type MacAddress,
} from "../devices/net.ts";''', r(8,13),
'import { Bytes, Struct, U16BE, U32BE } from "../bytes/index.ts";', r(15,15),
'''import { GATEWAY_ADDRESS, GATEWAY_IP, IpProtocol, ipv4_number, type Attachment } from "./ip.ts";
import { ipv4_host } from "./ipv4.ts";
import type { TcpConnection, TcpConnectOptions, TcpSession } from "./tcp.ts";
import {
  udp_datagram,
  type ParsedUdpDatagram,
  type UdpConnection,
  type UdpConnectOptions,
} from "./udp.ts";
''', r(41,42), r(88,107), r(135,220), r(304,411),
'''  const host = ipv4_host(ethernet, { attachments, connectTcp, receive_dns });''',
r(420,420), r(423,424), r(520,530).replace("await send_ip","await host.send_ip"),
r(771,777).replace("connect_udp(","host.connect_udp(").replace("connect_tcp(","host.connect_tcp("),
]
body=r(778,833)
a=body.index("          abort_tcp_flows(new Error"); b=body.index("        },\n      };\n      attachments.set")
body=body[:a]+'          host.detach(new Error("guest detached from network"), attachment);\n'+body[b:]
a=body.index("      abort_tcp_flows(new Error"); b=body.index("      ethernet.close();")
body=body[:a]+'      host.close(new Error("network closed"));\n      attachments.clear();\n'+body[b:]
net+=[body,r(834,869)]
w("network.ts",*net)
p=N+"index.ts"; s=open(p).read()
s=s.replace("  type UdpConnection,\n  type UdpConnectOptions,\n","")
s=s.rstrip("\n")+'\nexport type { UdpConnection, UdpConnectOptions } from "./udp.ts";\n'
open(p,"w").write(s)
