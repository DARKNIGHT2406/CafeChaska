// DRAFT - must be reviewed by a lawyer before launch
import LegalLayout from '@/components/LegalLayout';

export const metadata = {
    title: 'Contact Us | Cafe Chaska',
};

export default function ContactPage() {
    return (
        <LegalLayout title="Contact & Grievance Support">
            <p>
                For onboarding help, billing questions, privacy requests, or security reports regarding the Cafe Chaska
                platform, please reach us using the details below:
            </p>

            <div className="bg-cream/50 border border-wood/15 rounded-xl p-5 space-y-2">
                <p>
                    <strong>Entity Name:</strong> {'{{COMPANY_NAME}}'}
                </p>
                <p>
                    <strong>Support Email:</strong> {'{{SUPPORT_EMAIL}}'}
                </p>
                <p>
                    <strong>Grievance Officer:</strong> {'{{GRIEVANCE_OFFICER}}'}
                </p>
                <p>
                    <strong>Registered Address:</strong> {'{{ADDRESS}}'}
                </p>
            </div>

            <p className="text-xs text-dark/65">
                If your inquiry concerns an active food order or customer UPI payment made at a specific cafe, please
                contact the cafe&apos;s on-site staff directly with your order reference ID and UTR.
            </p>
        </LegalLayout>
    );
}
