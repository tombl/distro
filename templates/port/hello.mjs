import { bootLinux } from "lowland";

export async function hello(image) {
  const linux = await bootLinux({ image });
  try {
    return await linux.run(["hello"]);
  } finally {
    await linux.shutdown();
  }
}
