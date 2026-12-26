import { prisma } from "../db";
import type { Reading } from "../generated/prisma/client";

// One indexed lookup per sensor. The obvious alternative,
// include: { readings: { orderBy, take: 1 } } on sensor.findMany(), makes
// Prisma fetch every reading of every sensor and only then keep one of
// each: over a second with 90 days of history, on every dashboard poll.
export async function withLatestReading<T extends { id: string }>(sensors: T[]): Promise<(T & { readings: Reading[] })[]> {
  return Promise.all(
    sensors.map(async (sensor) => {
      const latest = await prisma.reading.findFirst({
        where: { sensorId: sensor.id },
        orderBy: { createdAt: "desc" },
      });
      return { ...sensor, readings: latest ? [latest] : [] };
    })
  );
}
