-- Count each program and its aliases in one directory.
WITH bin(folder) AS (VALUES ('/usr/bin')),
commands AS (
  SELECT name, CASE WHEN lsmode(mode) LIKE 'l%'
                    THEN data ELSE substr(name, length(folder) + 2) END AS program
  FROM bin, fsdir(folder)
  WHERE lsmode(mode) NOT LIKE 'd%'
)
SELECT program AS executable, count(*) AS commands, min(name) AS example
FROM commands
GROUP BY program
ORDER BY commands DESC, executable;
