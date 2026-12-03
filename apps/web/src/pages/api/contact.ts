import type { APIRoute } from 'astro';
import { contactFormSchema } from '@tcgmaster/shared';

export const POST: APIRoute = async ({ request }) => {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Invalid JSON payload' }, { status: 400 });
  }

  const parsed = contactFormSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json({ error: 'Please check your form fields', details: parsed.error.issues }, { status: 400 });
  }

  console.info('[contact] submission received:', {
    subject: parsed.data.subject,
    from: parsed.data.email,
  });

  return Response.json({ success: true, message: 'Message received. We will reply shortly.' });
};
