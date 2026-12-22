# Flights for TREK

## What it does

Open **Flights** in a trip. Choose a departure city or airport and a destination.
TREK remembers your home airport and adult count for you. The destination is shared
with everyone on the trip.

**Your dates** shows round trips leaving on the first day and flying back on
the last. **If you can move a little** compares dates up to three days either
side, with at most one day more or less away. It waits for the first check
and shows only flights cheaper than the lowest fare on your dates.
If there’s no fare on your dates, it shows all nearby options.
Times are local to each airport.
Prices are per adult for both flights, in the trip currency. The cheapest comes
first in each list.

**Book** opens the specific fare. **Check** opens the seller’s site, where
you may need to find the flight in a list. Both go through whentofly.io.
Check the final price before booking.
The seller may pay whentofly a commission. This never changes your price or
the order of results.

## Screenshots

![London to Lisbon for two adults over Easter](docs/screenshot.png)

[Dark mode](docs/dark.png) · [Phone](docs/phone.png) ·
[First visit](docs/first-visit.png) · [No matches](docs/empty.png)

In this sample, 26–29 March 2027 cost £165.50 per adult. Leaving three days
earlier cost £90, saving £75.50 each. The cheaper option leaves from Luton and
returns to Stansted. These previews use a local stand-in for TREK’s design kit.

## Permissions

- `db:read:trips` checks your access and reads the trip dates and currency.
- `db:own` saves your home airport, adult count and the trip’s destination on your server.
- `http:outbound:whentofly.io` lets your server ask for place suggestions and fares.
- `hook:user-data` lets TREK export or erase your personal settings.

Your server sends whentofly.io the text you type into the two place fields.
A fare search sends the selected places, dates, trip length, number of adults
and currency. Both requests carry a shared TREK tag and the add-on version.
Like any website, whentofly.io sees the address of the server making the request.
Names, trip titles, notes, saved trip places and IDs stay on your server.

## Setup

An administrator enables Flights in TREK and grants the permissions above.
No key or whentofly account is needed. Open a trip with future dates, pick
both places from the suggestions and press **Find flights**.

If fares are still loading, the page keeps the available flights visible.
When whentofly asks for a short wait, the page waits up to ten seconds
and checks that group once more. You can press **Check again** immediately
after a failed or incomplete check. A successful refresh starts a ten-minute
wait for that search. The server reuses complete results for up to four hours.
