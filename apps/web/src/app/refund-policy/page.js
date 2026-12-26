// DRAFT - must be reviewed by a lawyer before launch
import LegalLayout from '@/components/LegalLayout';
import { LEGAL_CONFIG } from '@/lib/legalConfig';

export const metadata = {
    title: 'Refund & Cancellation Policy | Cafe Chaska',
};

export default function RefundPolicyPage() {
    return (
        <LegalLayout title="Refund & Cancellation Policy">
            <p>
                This policy applies separately to (a) SaaS platform subscriptions paid by cafe owners to{' '}
                <strong>{LEGAL_CONFIG.companyName}</strong>, and (b) food and beverage orders placed by customers at cafes.
            </p>

            <section className="space-y-2">
                <h2 className="text-base font-bold text-dark">1. Cafe SaaS Subscriptions</h2>
                <ul className="list-disc pl-5 space-y-1">
                    <li>
                        <strong>Free Trial:</strong> Eligible new cafes start on a free trial period with no upfront card
                        charge.
                    </li>
                    <li>
                        <strong>Cancellation:</strong> Cafe owners may cancel their subscription at period end at any time
                        from <em>Settings &rarr; Plan &amp; Billing</em>. Access continues through the end of the already
                        paid billing cycle, and no further renewals are billed.
                    </li>
                    <li>
                        <strong>Refunds:</strong> Subscription fees for completed or ongoing partial billing periods are
                        generally non-refundable unless duplicate/erroneous billing occurred due to a verified technical
                        error. For billing support, email{' '}
                        <a href={`mailto:${LEGAL_CONFIG.supportEmail}`} className="font-semibold text-wood hover:underline">
                            {LEGAL_CONFIG.supportEmail}
                        </a>{' '}
                        within 7 days of charge.
                    </li>
                </ul>
            </section>

            <section className="space-y-2">
                <h2 className="text-base font-bold text-dark">2. Customer Food &amp; Beverage Orders</h2>
                <p>
                    Cafe Chaska is not a party to transactions between customers and cafes and never collects customer
                    order funds. Any cancellation, replacement, or refund for food orders or duplicate UPI transfers must
                    be handled directly with the cafe where the order was placed.
                </p>
            </section>
        </LegalLayout>
    );
}
