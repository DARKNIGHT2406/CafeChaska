import { NextResponse } from 'next/server';

export const runtime = 'nodejs';

export async function POST(request) {
    try {
        const formData = await request.formData();
        const file = formData.get('file');
        if (!file || typeof file.arrayBuffer !== 'function') {
            return NextResponse.json({ message: 'No file uploaded' }, { status: 400 });
        }

        const buffer = Buffer.from(await file.arrayBuffer());
        const mimeType = file.type || 'application/octet-stream';
        const dataUrl = `data:${mimeType};base64,${buffer.toString('base64')}`;
        return NextResponse.json({ url: dataUrl });
    } catch (err) {
        return NextResponse.json({ message: 'Upload failed', error: err.message }, { status: 500 });
    }
}
