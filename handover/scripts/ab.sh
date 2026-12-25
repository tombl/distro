#!/bin/bash
U=PORTAL_URL/
echo "== as is"; .amp/in/orb-backup/crash.sh $U
echo "== 64 GiB"; LIMIT=68719476736 .amp/in/orb-backup/crash.sh $U
echo finished
