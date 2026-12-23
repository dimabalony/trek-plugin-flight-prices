# Flights for TREK

## What it does

Open **Flights** in a trip, pick where you fly from and to, and see round-trip
fares for the dates of the trip.

- **Your dates**: out on the first day, back on the last.
- **If you can move a little**: cheaper flights up to three days either side, with
  at most one day more or less away. If your dates have no fare, it shows every
  nearby option.

Prices are per adult for both flights, before bags, in the trip's currency, cheapest
first. Times are local to each airport.

TREK remembers your departure city and number of adults for you alone. Everyone on
the trip shares the destination.

## Screenshots

![Flights from London to Lisbon for two adults over Easter](docs/screenshot.png)

[Dark mode](docs/dark.png) · [Phone](docs/phone.png) ·
[First visit](docs/first-visit.png)

Here the trip runs from 26 to 29 March 2027 and the cheapest flights on those dates
cost £177 per adult. Leaving three days earlier costs £90, which saves £87 each. That
flight leaves from Luton and comes back to Stansted.

## Who earns what

The plugin is free. **Book** opens the fare at the seller. **Check** opens the
seller's site, where you may have to find the flight in a list. Both links go
through whentofly.io, and the seller may pay whentofly a commission. That never
changes your price or the order of the flights. Check the final price before you
pay.

## What leaves your server

Your server, not the browser, asks whentofly.io for places and fares. It sends:

- the text typed into the two place fields;
- for a search, the two places, the dates, the trip length, the number of adults
  and the currency;
- a tag that says the request comes from TREK, the same for every server, and the
  plugin's version.

Like any website, whentofly.io also sees your server's address. Names, trip titles,
notes, places saved in the trip and IDs stay on your server. A browser visits
whentofly.io only when someone presses **Book** or **Check**.

## Permissions

- `db:read:trips` checks that you may see the trip and reads its dates and currency.
- `db:own` keeps your departure city, number of adults and the trip's destination.
- `http:outbound:whentofly.io` lets your server ask for places and fares. It can
  reach no other site.
- `hook:user-data` lets TREK export or erase your saved departure city and number of
  adults.

## Setup

Install Flights in **Admin → Plugins** and turn it on. It needs no key and no
account. Then open a trip with future dates, pick both places from the suggestions
and press **Find flights**.

Some fares take a few seconds. The page keeps what it has, waits up to ten seconds
and asks once more. After that, press **Check again**. Your server keeps complete
answers for up to four hours. A refreshed search can be refreshed again after ten
minutes.

Checked inside TREK 5.3.0 and 4.3.4.

Questions or a problem? Write to hello@whentofly.io.
