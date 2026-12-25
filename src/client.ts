import type { GetpayinClientConfig } from './config';
import { resolveConfig } from './config';
import { Cards } from './resources/cards';
import { Customers } from './resources/customers';
import { Invoices } from './resources/invoices';
import { Payments } from './resources/payments';
import { Products } from './resources/products';
import { Recurring } from './resources/recurring';
import { ReturnLinks } from './return-links';
import { Vcc } from './resources/vcc';
import { Webhooks } from './webhooks';

/**
 * The GetPayin integration client. Construct once with your integration's
 * `publicToken` and secret `hashToken`, then call the resource namespaces:
 *
 * - `invoices` — create checkouts.
 * - `payments` — void, refund, settle, reverse authorization, and check status.
 * - `customers`: save, read, change and delete customers, and read their payments.
 * - `products`: save, read, change and delete products, and read their sales.
 * - `vcc` — server-to-server raw-card charges.
 * - `cards`: open a hosted tokenization, charge, and revoke stored cards.
 * - `recurring` — create and manage recurring mandates.
 * - `webhooks` — verify inbound webhook signatures.
 * - `returnLinks`: verify the browser redirect and app return link.
 *
 * @example
 * const getpayin = new GetpayinClient({ publicToken, hashToken });
 * const { checkoutUrl } = await getpayin.invoices.create({ ... });
 */
export class GetpayinClient {
  readonly invoices: Invoices;

  readonly payments: Payments;

  readonly products: Products;

  readonly customers: Customers;

  readonly vcc: Vcc;

  readonly cards: Cards;

  readonly recurring: Recurring;

  readonly webhooks: Webhooks;

  readonly returnLinks: ReturnLinks;

  constructor(config: GetpayinClientConfig) {
    const resolved = resolveConfig(config);

    this.invoices = new Invoices(resolved);
    this.payments = new Payments(resolved);
    this.products = new Products(resolved);
    this.customers = new Customers(resolved);
    this.vcc = new Vcc(resolved);
    this.cards = new Cards(resolved);
    this.recurring = new Recurring(resolved);
    this.webhooks = new Webhooks(resolved);
    this.returnLinks = new ReturnLinks(resolved);
  }
}
