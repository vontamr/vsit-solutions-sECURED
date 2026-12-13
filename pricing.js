/**
 * Checkout helpers for VSIT Secured Payment Links.
 * Displayed plan rates and the on-page calculator formula stay in sync
 * with the $99 / $149 / $199 list prices.
 *
 * Payment Link unit prices:
 *   Starter monthly $99 / workstation / month
 *   Pro monthly $149 / workstation / month
 *   Enterprise monthly $199 / workstation / month
 *   Starter annual $480 / workstation / year ($40/mo billed annually)
 *   Pro annual $1,430.40 / workstation / year ($119.20/mo billed annually)
 *   Enterprise annual $1,910.40 / workstation / year ($159.20/mo billed annually)
 *
 * Payment Links only accept an integer ?quantity= of a single unit price, so
 * servers (1.2x) and volume discounts are folded into a rounded quantity that
 * gets as close as possible to the amount due.
 */
(function (root) {
  const DISPLAY_MONTHLY_RATES = { starter: 99, pro: 149, enterprise: 199 };
  const SERVER_MULTIPLIER = 1.2;

  // $99 / workstation / month Starter Payment Link (Stripe: "Starter monthly 99",
  // recurring monthly, adjustable quantity 1-99). Do not use the old $50 Starter
  // monthly link (https://buy.stripe.com/5kQeVe2bN9lu5XofXv0ZW00).
  const STARTER_MONTHLY_PAYMENT_LINK = "https://buy.stripe.com/00w6oI17JgNWbhI5iR0ZW0d";

  const STRIPE_LINKS = {
    starter: {
      monthly: STARTER_MONTHLY_PAYMENT_LINK,
      annual: "https://buy.stripe.com/cNi14o2bNfJS2Lc5iR0ZW03"
    },
    pro: {
      monthly: "https://buy.stripe.com/14A14o4jV8hqgC2eTr0ZW01",
      annual: "https://buy.stripe.com/dRmbJ26s39lu71s3aJ0ZW04"
    },
    enterprise: {
      monthly: "https://buy.stripe.com/bJe5kE4jV1T2gC2aDb0ZW02",
      annual: "https://buy.stripe.com/eVq4gAcQr7dm1H8fXv0ZW05"
    }
  };

  const STRIPE_UNIT_PRICES = {
    starter: { monthly: 99, annual: 480 },
    pro: { monthly: 149, annual: 1430.40 },
    enterprise: { monthly: 199, annual: 1910.40 }
  };

  function getVolumeDiscount(deviceCount) {
    if (deviceCount >= 25) return 0.85;
    if (deviceCount >= 10) return 0.90;
    return 1;
  }

  /**
   * Same formula the protection page uses for the big card totals.
   * Annual values on the page are 20% off the monthly total (not ×12).
   */
  function getDisplayedTotal(plan, workstations, servers, billingCycle) {
    const ws = parseInt(workstations, 10) || 0;
    const sv = parseInt(servers, 10) || 0;
    const discount = getVolumeDiscount(ws + sv);
    let base = DISPLAY_MONTHLY_RATES[plan];
    if (!base) throw new Error("Unknown plan: " + plan);
    if (billingCycle === "annual") base *= 0.8;
    return Math.round((ws * base + sv * (base * SERVER_MULTIPLIER)) * discount);
  }

  function money(n) {
    return Math.round(Number(n) * 100) / 100;
  }

  function formatMoney(n) {
    return "$" + money(n).toLocaleString("en-US", {
      minimumFractionDigits: money(n) % 1 === 0 ? 0 : 2,
      maximumFractionDigits: 2
    });
  }

  // Orders of 10+ devices, or any servers, are not sold through a Payment Link
  // (whole-number quantities cannot match volume discounts or the 1.2x server rate).
  // They go through a "Request an invoice" email instead.
  const INVOICE_EMAIL = "info@vsitsecured.com";
  const INVOICE_DEVICE_THRESHOLD = 10;

  function needsInvoice(workstations, servers) {
    const ws = parseInt(workstations, 10) || 0;
    const sv = parseInt(servers, 10) || 0;
    return sv > 0 || ws + sv >= INVOICE_DEVICE_THRESHOLD;
  }

  function buildInvoiceRequest(plan, ws, sv, billingCycle) {
    const planLabel = plan.charAt(0).toUpperCase() + plan.slice(1);
    const displayedTotal = getDisplayedTotal(plan, ws, sv, billingCycle);
    const subject = "Invoice request: VSIT Secured " + planLabel + " | " + ws + " workstations, "
      + sv + " servers | " + billingCycle + " billing";
    const body = "Hello VSIT Secured,\n\nPlease send an invoice for:\n"
      + "Plan: " + planLabel + "\nWorkstations: " + ws + "\nServers: " + sv
      + "\nBilling: " + billingCycle + "\nQuoted total on site: " + formatMoney(displayedTotal) + "/mo"
      + (billingCycle === "annual" ? " billed annually" : "")
      + "\n\nCompany name:\nContact name and phone:\n";
    const mailto = "mailto:" + INVOICE_EMAIL + "?subject=" + encodeURIComponent(subject)
      + "&body=" + encodeURIComponent(body);
    return {
      plan: plan, billingCycle: billingCycle, workstations: ws, servers: sv, devices: ws + sv,
      displayedTotal: displayedTotal, quantity: 0, chargedTotal: 0, delta: 0,
      link: "", url: "", clientReferenceId: "",
      ready: false, invoice: true, invoiceUrl: mailto, invoiceSubject: subject,
      error: ""
    };
  }

  /**
   * Build a Payment Link URL whose charged amount is as close as possible
   * to the on-page total (monthly) or to 12× that total (annual).
   *
   * Annual Payment Links bill a full year upfront. The on-page annual figure
   * is the discounted monthly rate (shown as /mo billed annually),
   * so the amount due today is 12 × the on-page annual total, which matches
   * how the Pro and Enterprise annual links are priced.
   *
   * If a link is not configured, ready is false and url is empty. Callers must not open
   * checkout in that case.
   */
  function buildCheckout(plan, workstations, servers, billingCycle) {
    const ws = parseInt(workstations, 10) || 0;
    const sv = parseInt(servers, 10) || 0;
    if (needsInvoice(ws, sv)) {
      return buildInvoiceRequest(plan, ws, sv, billingCycle);
    }
    if (!STRIPE_LINKS[plan] || STRIPE_LINKS[plan][billingCycle] === undefined) {
      throw new Error("Unknown plan or billing cycle: " + plan + " " + billingCycle);
    }
    const displayedTotal = getDisplayedTotal(plan, ws, sv, billingCycle);
    const unitPrice = STRIPE_UNIT_PRICES[plan][billingCycle];
    const link = STRIPE_LINKS[plan][billingCycle];
    const target = billingCycle === "annual" ? displayedTotal * 12 : displayedTotal;
    if (!link) {
      return {
        plan: plan,
        billingCycle: billingCycle,
        workstations: ws,
        servers: sv,
        devices: ws + sv,
        billableUnits: ws + sv * SERVER_MULTIPLIER,
        displayedTotal: displayedTotal,
        target: target,
        unitPrice: unitPrice,
        quantity: 0,
        chargedTotal: 0,
        delta: 0,
        link: "",
        url: "",
        clientReferenceId: "",
        ready: false,
        invoice: false,
        error: "The $99 Starter monthly checkout link is not available yet. Book a free assessment or contact us to start."
      };
    }
    const quantity = Math.max(1, Math.round(target / unitPrice));
    const chargedTotal = money(quantity * unitPrice);
    const delta = money(chargedTotal - target);
    const ref = [plan, billingCycle, ws + "ws", sv + "sv"].join("-");
    const url = link + "?quantity=" + encodeURIComponent(String(quantity))
      + "&client_reference_id=" + encodeURIComponent(ref);
    return {
      plan: plan,
      billingCycle: billingCycle,
      workstations: ws,
      servers: sv,
      devices: ws + sv,
      billableUnits: ws + sv * SERVER_MULTIPLIER,
      displayedTotal: displayedTotal,
      target: target,
      unitPrice: unitPrice,
      quantity: quantity,
      chargedTotal: chargedTotal,
      delta: delta,
      link: link,
      url: url,
      clientReferenceId: ref,
      ready: true,
      invoice: false,
      error: ""
    };
  }

  function checkoutSummaryText(info) {
    if (info.invoice) {
      return "Quote: " + formatMoney(info.displayedTotal) + "/mo"
        + (info.billingCycle === "annual" ? " billed annually" : "")
        + " for " + info.workstations + " workstations and " + info.servers + " servers. "
        + "Orders of 10+ devices or any servers are invoiced instead of paid by card checkout. "
        + "Continue to email us an invoice request with these details.";
    }
    if (!info.ready) {
      return info.error || "Checkout for this plan is not available yet.";
    }
    const cycleLabel = info.billingCycle === "annual" ? "annual (billed upfront)" : "monthly";
    let text = "Stripe checkout: " + formatMoney(info.chargedTotal)
      + " " + cycleLabel
      + " (" + info.quantity + " × " + formatMoney(info.unitPrice)
      + " Payment Link units).";
    if (info.billingCycle === "annual") {
      text += " On-page quote: " + formatMoney(info.displayedTotal)
        + "/mo billed annually (20% off monthly). Annual plans bill a full year upfront, so the amount due today is 12 × that ("
        + formatMoney(info.target) + ").";
    } else {
      text += " On-page total: " + formatMoney(info.displayedTotal) + "/mo.";
    }
    if (info.delta !== 0) {
      const off = formatMoney(Math.abs(info.delta));
      const dir = info.delta > 0 ? "more" : "less";
      text += " Payment Links only allow whole quantities, so this is "
        + off + " " + dir + " than the exact quote.";
    } else {
      text += " This matches the quote.";
    }
    return text;
  }

  root.VSITPricing = {
    DISPLAY_MONTHLY_RATES: DISPLAY_MONTHLY_RATES,
    STRIPE_LINKS: STRIPE_LINKS,
    STRIPE_UNIT_PRICES: STRIPE_UNIT_PRICES,
    SERVER_MULTIPLIER: SERVER_MULTIPLIER,
    needsInvoice: needsInvoice,
    getVolumeDiscount: getVolumeDiscount,
    getDisplayedTotal: getDisplayedTotal,
    buildCheckout: buildCheckout,
    checkoutSummaryText: checkoutSummaryText,
    formatMoney: formatMoney
  };
})(typeof window !== "undefined" ? window : globalThis);
