// DRAFT - must be reviewed by a lawyer before launch
import LegalLayout from '@/components/LegalLayout';
import { LEGAL_CONFIG } from '@/lib/legalConfig';

export const metadata = {
    title: 'Privacy Policy | Cafe Chaska',
};

export default function PrivacyPolicyPage() {
    return (
        <LegalLayout title="Privacy Policy">
            <p>
                This Privacy Policy explains how <strong>{LEGAL_CONFIG.companyName}</strong> (&ldquo;Cafe Chaska&rdquo;,
                &ldquo;we&rdquo;, &ldquo;us&rdquo;) collects, uses, shares, and protects information when customers scan a
                table QR code to order or when cafe owners and staff use our platform.
            </p>

            <section className="space-y-2">
                <h2 className="text-base font-bold text-dark">1. Information We Collect</h2>
                <ul className="list-disc pl-5 space-y-1">
                    <li>
                        <strong>Customers (QR Table Ordering):</strong> Your optional display name, table number, ordered
                        menu items, special instructions, payment method choice (pay at counter or UPI), and any UTR
                        reference number you submit for verification. We also store active order identifiers in your
                        device&apos;s browser storage (<code>localStorage</code>) so you can track order status after refreshing.
                    </li>
                    <li>
                        <strong>Cafe Owners &amp; Staff:</strong> Cafe name, business slug, owner/staff names, usernames,
                        email address, phone number, GSTIN (if GST invoicing is enabled), UPI VPA details, hashed
                        passwords, and audit logs of security and payment actions.
                    </li>
                </ul>
            </section>

            <section className="space-y-2">
                <h2 className="text-base font-bold text-dark">2. How We Use Information</h2>
                <p>
                    We use collected data strictly to deliver table orders to the cafe&apos;s kitchen dashboard, update
                    live order status, support manual UPI payment verification, issue GST bills/receipts when configured
                    by the cafe, send account security or verification emails, manage SaaS subscriptions, and prevent
                    fraud or abuse.
                </p>
            </section>

            <section className="space-y-2">
                <h2 className="text-base font-bold text-dark">3. Third-Party Service Providers</h2>
                <p>To operate the platform reliably, limited data is processed by infrastructure partners:</p>
                <ul className="list-disc pl-5 space-y-1">
                    <li><strong>Vercel:</strong> Application hosting, serverless execution, and uploaded menu media storage.</li>
                    <li><strong>Neon:</strong> Managed PostgreSQL database hosting.</li>
                    <li><strong>Google Gemini:</strong> Optional AI menu image/PDF digitization when triggered by a cafe admin.</li>
                    <li><strong>Razorpay:</strong> Platform SaaS subscription billing for cafes (kept separate from customer food payments).</li>
                    <li><strong>Resend:</strong> Transactional email delivery (verification codes, password resets, and onboarding emails).</li>
                    <li><strong>Sentry:</strong> Error monitoring and diagnostics for unexpected server or browser failures (configured with PII scrubbing and without intentionally sending personal data).</li>
                </ul>
            </section>

            <section className="space-y-2">
                <h2 className="text-base font-bold text-dark">4. Cookies</h2>
                <p>
                    We use an essential, HttpOnly authentication session cookie for logged-in cafe staff and platform
                    administrators. We do not use third-party advertising or cross-site tracking cookies.
                </p>
            </section>

            <section className="space-y-2">
                <h2 className="text-base font-bold text-dark">5. Data Retention, Security &amp; Deletion Requests</h2>
                <p>
                    Data is protected in transit over HTTPS, isolated per cafe tenant, and passwords/reset tokens are
                    stored only as cryptographic hashes. Account and order records are retained as long as needed to
                    provide the service and comply with applicable accounting/tax laws.
                </p>
                <p>
                    To request access, export, correction, or deletion of personal data, email{' '}
                    <a href={`mailto:${LEGAL_CONFIG.supportEmail}`} className="font-semibold text-wood hover:underline">
                        {LEGAL_CONFIG.supportEmail}
                    </a>{' '}
                    or contact our Grievance Officer <strong>{LEGAL_CONFIG.grievanceOfficer}</strong> at{' '}
                    <strong>{LEGAL_CONFIG.address}</strong>.
                </p>
            </section>
        </LegalLayout>
    );
}
