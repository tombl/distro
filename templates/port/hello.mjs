import { Linux } from "lowland";

export async function hello(image) {
  const linux = await Linux.create({ image });
  try {
    return await linux.run(["hello"]);
  } finally {
    await linux.shutdown();
  }
}
