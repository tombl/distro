#!/bin/bash
# Does linux#143 conflict with Linux 7.4 (linux#111)? Run in the linux checkout.
MB=b0bf785afcb6f59b8288cc07dfff6f9688e5bec2
m() { git merge-tree --write-tree --name-only --merge-base="$1" "$2" "$3"; }
W=$(m $MB origin/linux-7.3.11 origin/wasm); echo "wasm into 7.4: exit $?"; echo "$W" | tail -n +2 | head -20
gh api repos/tombl/linux/compare/wasm...wip/exec-path --jq '"#143 base \(.merge_base_commit.sha) behind=\(.behind_by) ahead=\(.ahead_by)"'
E=$(m $MB origin/linux-7.3.11 origin/wip/exec-path); echo "wasm plus #143 into 7.4: exit $?"; echo "$E" | tail -n +2 | head -20
