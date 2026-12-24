// One launch in a race for the single-instance lock: bun single-instance.ts ENDPOINT START_TIME ID
import { acquireSingleInstance } from "../../src/platform/single-instance"

const [endpoint, start, id] = process.argv.slice(2) as [string, string, string]
// Spin, because a timer would spread the launches over a millisecond or more.
while (Date.now() < Number(start));

try {
  const lock = await acquireSingleInstance("race", [id], { endpoint, onReopen: argv => console.log(`received ${argv[0]}`) })
  console.log(lock.primary ? `primary ${id}` : `forwarded ${id}`)
  // Hold the lock until the test kills this process.
  if (lock.primary) setInterval(() => {}, 1000)
} catch (error) {
  console.log(`failed ${id} ${(error as NodeJS.ErrnoException).code}`)
}
