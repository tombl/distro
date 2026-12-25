// SPDX-License-Identifier: MIT

import { download, exec, file, merge, tree } from "../../build/index.ts";
import { BUILD_ENV, busybox_files, pkg } from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Prints each root trusted to sign TLS server certificates: its label, a tab
// and its DER bytes as printf escapes. In Mozilla's list, a certificate and
// its trust are separate objects with the same issuer and serial number.
const TRUSTED = String.raw`
/^#/ || /^$/ { next }
$1 == "CKA_CLASS" { label = issuer = serial = "" }
$1 == "CKA_LABEL" { label = $0; sub(/^[^"]*"/, "", label); sub(/"$/, "", label) }
$2 == "MULTILINE_OCTAL" {
  name = $1
  bytes = ""
  while ((getline line) > 0 && line != "END") bytes = bytes line
  if (name == "CKA_ISSUER") issuer = bytes
  if (name == "CKA_SERIAL_NUMBER") serial = bytes
  if (name == "CKA_VALUE") roots[issuer, serial] = label "\t" bytes
}
$1 == "CKA_TRUST_SERVER_AUTH" && $3 == "CKT_NSS_TRUSTED_DELEGATOR" { trusted[issuer, serial] }
END { for (key in trusted) print roots[key] }
`;

const SCRIPT = String.raw`
awk -f trusted.awk certdata.txt | sort > roots
mkdir -p /out/etc/ssl
while IFS="$(printf '\t')" read -r label der; do
  printf '%s\n-----BEGIN CERTIFICATE-----\n' "$label"
  printf "$der" | base64 -w 64
  printf '%s\n' '-----END CERTIFICATE-----'
done < roots > /out/etc/ssl/cert.pem
`;

export const caCertificates = pkg(() => ({
  name: "ca-certificates",
  version: pin.version,
  description: "Mozilla's list of trusted certificate authorities",
  license: "MPL-2.0",
  // GNU make's own recipe needs none of this, so BusyBox is enough.
  files: exec({
    label: `ca-certificates-${pin.version}`,
    root: merge(
      busybox_files,
      tree({
        "/build/certdata.txt": download(pin.url, pin.integrity),
        "/build/trusted.awk": file(TRUSTED),
      }),
    ),
    cwd: "/build",
    env: BUILD_ENV,
    argv: ["sh", "-ec", SCRIPT],
  }),
}));
