# ends when more than $1 lines report a hang, crash, error or the end
while [ "$(grep -acE 'still stuck|CRASH|ERROR|runner|dump failed|END' /tmp/hang/log)" -le "$1" ]; do sleep 5; done
bash "$(dirname "$0")/status.sh"
