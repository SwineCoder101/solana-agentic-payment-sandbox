import { connection } from "next/server";
import { getAgentStatus } from "@/lib/agent/server";

export async function GET() {
  await connection();
  return Response.json(await getAgentStatus());
}
