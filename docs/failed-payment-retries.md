# Failed payment retries

When a renewal payment fails we retry it automatically before asking anyone to step in. This process is often called dunning.

## Retry schedule

We make 3 attempts in total. The first is on the invoice due date, the second is 2 days after the due date, and the third is 4 days after the due date. The schedule is the same for card and UPI.

## Past due status

A subscription becomes past_due when its latest invoice has a failed payment and is still unpaid. It returns to active as soon as that invoice is paid.

## What the customer is told

We email the customer after every failed attempt. The email gives the reason in plain words and a secure link to pay or to update the payment method.

## After the final attempt

After the third failure we stop retrying and the invoice stays open. The customer keeps access for a 7-day grace period, counted from the last attempt, and is then suspended. If the invoice is still unpaid 30 days after its due date, the subscription is canceled.

## Paying an overdue invoice manually

A customer can pay an open invoice at any time from the link in the email. Paying manually cancels any retries that are still scheduled, so they are not charged twice.
