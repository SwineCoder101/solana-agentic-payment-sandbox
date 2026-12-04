import { connection } from "next/server";
import { getDb } from "@/lib/db";
import { errorResponse, readJson } from "@/lib/http";
import { listInvoices, toInvoiceDto } from "@/lib/invoices/repo";
import { createInvoice } from "@/lib/invoices/service";

export async function GET() {
  await connection();
  const rows = listInvoices(getDb());
  return Response.json({
    invoices: rows.map((row) => ({ ...toInvoiceDto(row), signature: row.signature })),
  });
}

export async function POST(request: Request) {
  try {
    const invoice = createInvoice(getDb(), await readJson(request));
    return Response.json({ invoice: toInvoiceDto(invoice) }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
