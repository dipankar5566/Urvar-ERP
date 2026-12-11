// Ported from D:\urvar-crm\src\lib\pdf\quotation-pdf.tsx — same layout
// (header, "Quoted To" block, item table, totals, terms footer), rebuilt
// against this repo's own fmtMoney for currency formatting instead of
// CRM's inr() helper.
import { Document, Page, View, Text, StyleSheet, renderToBuffer } from "@react-pdf/renderer";
import { fmtMoney } from "@/lib/format";

const styles = StyleSheet.create({
  page: { padding: 32, fontSize: 10, fontFamily: "Helvetica" },
  headerRow: { flexDirection: "row", justifyContent: "space-between", marginBottom: 16 },
  companyName: { fontSize: 16, fontWeight: 700 },
  tagline: { fontSize: 9, color: "#555" },
  headerRight: { alignItems: "flex-end" },
  quotationNumber: { fontSize: 13, fontWeight: 700 },
  statusLine: { fontSize: 9, color: "#555", marginTop: 2 },
  infoBlock: { flexDirection: "row", justifyContent: "space-between", marginBottom: 12, padding: 8, backgroundColor: "#f4f4f4" },
  infoLabel: { fontSize: 8, color: "#666" },
  infoValue: { fontSize: 10, fontWeight: 700 },
  table: { marginTop: 8, borderTop: "1px solid #ccc" },
  tableHeaderRow: { flexDirection: "row", backgroundColor: "#eee", paddingVertical: 4, paddingHorizontal: 4 },
  tableRow: { flexDirection: "row", paddingVertical: 4, paddingHorizontal: 4, borderBottom: "1px solid #eee" },
  colProduct: { width: "40%" },
  colQty: { width: "12%", textAlign: "right" },
  colUnitPrice: { width: "16%", textAlign: "right" },
  colDisc: { width: "12%", textAlign: "right" },
  colLineTotal: { width: "20%", textAlign: "right" },
  headerCell: { fontSize: 9, fontWeight: 700 },
  productName: { fontSize: 10 },
  productMeta: { fontSize: 8, color: "#666" },
  totals: { marginTop: 12, alignSelf: "flex-end", width: "45%" },
  totalRow: { flexDirection: "row", justifyContent: "space-between", paddingVertical: 2 },
  totalRowBold: { flexDirection: "row", justifyContent: "space-between", paddingVertical: 4, borderTop: "1px solid #ccc", marginTop: 4 },
  totalLabel: { fontSize: 10 },
  totalLabelBold: { fontSize: 11, fontWeight: 700 },
  terms: { marginTop: 24, fontSize: 8, color: "#555" },
  termsTitle: { fontSize: 9, fontWeight: 700, marginBottom: 2 },
});

export type QuotationPdfItem = {
  productName: string;
  sku: string;
  category: string;
  unit: string;
  quantity: string;
  unitPrice: string;
  discountPercent: string;
  lineTotal: string;
};

export type QuotationPdfData = {
  quotationNumber: string;
  status: string;
  createdAt: string;
  validUntil: string | null;
  subtotal: string;
  discountPercent: string;
  discountAmount: string;
  freightAmount: string;
  taxAmount: string;
  totalAmount: string;
  termsAndConditions: string | null;
  notes: string | null;
  recipientName: string;
  recipientReference: string;
  recipientLocation: string;
  items: QuotationPdfItem[];
};

function money(v: string): string {
  return fmtMoney(Number(v));
}

function QuotationDocument({ data }: { data: QuotationPdfData }) {
  return (
    <Document>
      <Page size="A4" style={styles.page}>
        <View style={styles.headerRow}>
          <View>
            <Text style={styles.companyName}>Urvar Natural Pvt. Ltd.</Text>
            <Text style={styles.tagline}>Organic fertilizer &amp; vermicompost</Text>
          </View>
          <View style={styles.headerRight}>
            <Text style={styles.quotationNumber}>{data.quotationNumber}</Text>
            <Text style={styles.statusLine}>{new Date(data.createdAt).toLocaleDateString("en-IN")} · {data.status}</Text>
          </View>
        </View>

        <View style={styles.infoBlock}>
          <View>
            <Text style={styles.infoLabel}>Quoted To</Text>
            <Text style={styles.infoValue}>{data.recipientName}</Text>
            <Text style={styles.infoLabel}>{data.recipientReference} · {data.recipientLocation}</Text>
          </View>
          {data.validUntil && (
            <View>
              <Text style={styles.infoLabel}>Valid Until</Text>
              <Text style={styles.infoValue}>{new Date(data.validUntil).toLocaleDateString("en-IN")}</Text>
            </View>
          )}
        </View>

        <View style={styles.table}>
          <View style={styles.tableHeaderRow}>
            <Text style={[styles.headerCell, styles.colProduct]}>Product</Text>
            <Text style={[styles.headerCell, styles.colQty]}>Qty</Text>
            <Text style={[styles.headerCell, styles.colUnitPrice]}>Unit Price</Text>
            <Text style={[styles.headerCell, styles.colDisc]}>Disc %</Text>
            <Text style={[styles.headerCell, styles.colLineTotal]}>Line Total</Text>
          </View>
          {data.items.map((item, i) => (
            <View key={i} style={styles.tableRow}>
              <View style={styles.colProduct}>
                <Text style={styles.productName}>{item.productName}</Text>
                <Text style={styles.productMeta}>{item.sku} · {item.category}</Text>
              </View>
              <Text style={styles.colQty}>{item.quantity} {item.unit}</Text>
              <Text style={styles.colUnitPrice}>{money(item.unitPrice)}</Text>
              <Text style={styles.colDisc}>{item.discountPercent}%</Text>
              <Text style={styles.colLineTotal}>{money(item.lineTotal)}</Text>
            </View>
          ))}
        </View>

        <View style={styles.totals}>
          <View style={styles.totalRow}>
            <Text style={styles.totalLabel}>Subtotal</Text>
            <Text style={styles.totalLabel}>{money(data.subtotal)}</Text>
          </View>
          <View style={styles.totalRow}>
            <Text style={styles.totalLabel}>Discount ({data.discountPercent}%)</Text>
            <Text style={styles.totalLabel}>-{money(data.discountAmount)}</Text>
          </View>
          <View style={styles.totalRow}>
            <Text style={styles.totalLabel}>Tax (GST)</Text>
            <Text style={styles.totalLabel}>{money(data.taxAmount)}</Text>
          </View>
          <View style={styles.totalRow}>
            <Text style={styles.totalLabel}>Freight</Text>
            <Text style={styles.totalLabel}>{money(data.freightAmount)}</Text>
          </View>
          <View style={styles.totalRowBold}>
            <Text style={styles.totalLabelBold}>Total</Text>
            <Text style={styles.totalLabelBold}>{money(data.totalAmount)}</Text>
          </View>
        </View>

        {data.termsAndConditions && (
          <View style={styles.terms}>
            <Text style={styles.termsTitle}>Terms &amp; Conditions</Text>
            <Text>{data.termsAndConditions}</Text>
          </View>
        )}
      </Page>
    </Document>
  );
}

export async function renderQuotationPdf(data: QuotationPdfData): Promise<Buffer> {
  return renderToBuffer(<QuotationDocument data={data} />);
}
