#!/bin/sh
# In a guest: two busy Ruby threads while the main thread sleeps 20 times for 50 ms. Waits up to 30 s. Native takes 4 s.
rm -f /tmp/beat
ruby -e 'r=true; a=b=0; sleep 1.5; Thread.new{a+=1 while r}; Thread.new{b+=1 while r}; n=0; t=Process.clock_gettime(Process::CLOCK_MONOTONIC); 20.times{sleep 0.05; File.write("/tmp/beat", "#{n+=1} wakes in #{(Process.clock_gettime(Process::CLOCK_MONOTONIC)-t).round(2)}s")}; r=false; File.write("/tmp/beat", File.read("/tmp/beat")+" finished counts #{a/1000}k #{b/1000}k")' >/dev/null 2>&1 &
i=0
while [ $i -lt 60 ] && ! grep -q finished /tmp/beat 2>/dev/null; do
  sleep 0.5
  i=$((i + 1))
done
echo "RESULT $(cat /tmp/beat 2>/dev/null)"
exit 0
