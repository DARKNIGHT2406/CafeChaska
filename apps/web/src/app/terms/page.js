// DRAFT - must be reviewed by a lawyer before launch
import LegalLayout from '@/components/LegalLayout';
import { LEGAL_CONFIG } from '@/lib/legalConfig';

export const metadata = {
    title: 'Terms of Service | Cafe Chaska',
};

export default function TermsOfServicePage() {
    return (
        <LegalLayout title="Terms of Service">
            <p>
                These Terms of Service govern use of the Cafe Chaska platform operated by{' '}
                <strong>{LEGAL_CONFIG.companyName}</strong> (&ldquo;we&rdquo;, &ldquo;us&rdquo;) at{' '}
                <strong>{LEGAL_CONFIG.address}</strong>.
            </p>

            <section className="space-y-2">
                <h2 className="text-base font-bold text-dark">1. Platform Role</h2>
                <p>
                    Cafe Chaska provides software tools for cafes to publish digital menus, accept QR table orders, manage
                    kitchen status, and generate order bills. Each cafe is an independent business responsible for its menu
                    pricing, food quality, allergens, tax compliance (including GST settings and GSTIN accuracy), and
                    service delivery.
                </p>
            </section>

            <section className="space-y-2">
                <h2 className="text-base font-bold text-dark">2. Cafe-Customer Payments &amp; UPI Verification</h2>
                <p>
                    Cafe Chaska is <strong>not a payment intermediary or party</strong> to food/beverage transactions
                    between customers and cafes. When a cafe displays a UPI QR or accepts Pay-at-Counter payments, funds
                    pass directly between the customer and the cafe. Customers submitting a UTR mark an order as
                    payment-claimed only; the cafe is solely responsible for manually verifying actual credit in its bank
                    or UPI app before preparing or confirming orders.
                </p>
            </section>

            <section className="space-y-2">
                <h2 className="text-base font-bold text-dark">3. Cafe Accounts &amp; Acceptable Use</h2>
                <p>
                    Cafe owners are responsible for safeguarding login credentials, managing staff permissions, and ensuring
                    uploaded menu content and logos are lawful and accurately represent offerings. Automated abuse,
                    unauthorized cross-tenant probing, or submitting fraudulent UTRs or orders is strictly prohibited.
                </p>
            </section>

            <section className="space-y-2">
                <h2 className="text-base font-bold text-dark">4. SaaS Subscriptions &amp; Account Suspension</h2>
                <p>
                    New self-serve cafes may receive a 14-day free trial. Paid SaaS subscriptions renew periodically via
                    Razorpay. If a subscription remains unpaid past any applicable grace period, the cafe admin panel may
                    switch to read-only mode (with data export still available) and online QR ordering may be paused until
                    payment is restored. Existing customer/cafe data is never automatically deleted on suspension.
                </p>
            </section>

            <section className="space-y-2">
                <h2 className="text-base font-bold text-dark">5. Contact</h2>
                <p>
                    Questions about these Terms may be sent to{' '}
                    <a href={`mailto:${LEGAL_CONFIG.supportEmail}`} className="font-semibold text-wood hover:underline">
                        {LEGAL_CONFIG.supportEmail}
                    </a>
                    .
                </p>
            </section>
        </LegalLayout>
    );
}
