#!/bin/bash
U=http://localhost:5910/
echo "== as is"; .amp/in/orb-backup/crash.sh $U
echo "== 64 GiB"; LIMIT=68719476736 .amp/in/orb-backup/crash.sh $U
echo finished
