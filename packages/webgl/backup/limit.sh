cd /home/user/workspace/repo/.amp/in/orb-backup; . <(grep ^export pw.sh); export DISPLAY=:9
exec node limit.mjs "$@"
