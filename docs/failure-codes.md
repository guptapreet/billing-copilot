# Payment failure codes

Each failed payment has a code that says why it failed. This page lists what each code means and what to do next.

## card_declined

The customer's bank refused the charge without giving a reason. Retrying can work. If the next attempt also fails, ask the customer to call their bank or use another card.

## insufficient_funds

The account did not have enough money at the time of the charge. This often fixes itself, so let the scheduled retries run before contacting the customer.

## expired_card

The saved card is past its expiry date. Retrying cannot work. Ask the customer to add a new card.

## upi_timeout

The bank or UPI network did not answer in time. This is a temporary network problem, not a problem with the customer's account. Let the retry run, and do not ask the customer to do anything.

## upi_declined_by_bank

The customer's bank refused the UPI debit, for example because of a daily limit. Let the retry run once. If it fails again, ask the customer to contact their bank or pay by card.

## upi_mandate_revoked

The customer turned off the Autopay mandate in their UPI app. Retrying cannot work. The customer has to approve a new mandate or switch to a card.
