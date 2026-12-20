// PicklePro · customer support tickets (Supabase new_support_tickets, RLS: customers insert/read their own rows;
// a trigger notifies the customer and admins). No ticket is reported as created unless the insert succeeded.
import { supabase, isSupabaseConfigured } from '@/lib/supabase';

export type NewSupportTicketCategory = 'CALLBACK' | 'ORDER' | 'PAYMENT' | 'REFUND' | 'PRODUCT' | 'ACCOUNT' | 'OTHER';

export async function createSupportTicketApi(input: {
  category: NewSupportTicketCategory;
  subject: string;
  message?: string;
  orderId?: string;
  contactPhone?: string;
}): Promise<{ id: string; ticketNumber: string }> {
  if (!supabase || !isSupabaseConfigured()) throw new Error('Support requests need an internet connection.');
  const { data: auth } = await supabase.auth.getUser();
  const userId = auth.user?.id;
  if (!userId) throw new Error('Please sign in to contact support.');
  const { data, error } = await supabase
    .from('new_support_tickets')
    .insert({
      user_id: userId,
      category: input.category,
      subject: input.subject,
      message: input.message ?? '',
      order_id: input.orderId ?? null,
      contact_phone: input.contactPhone ?? null,
    })
    .select('id, ticket_number')
    .single();
  if (error || !data) throw new Error(error?.message || 'Unable to create the support request.');
  return { id: String(data.id), ticketNumber: String(data.ticket_number) };
}
