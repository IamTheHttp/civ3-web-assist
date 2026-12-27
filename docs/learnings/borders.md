# Who owns a tile (cultural borders)

The game's rule, read from the GOG exe: border redraw 0x5D4830, choice between two cities 0x5D3850, gaps 0x5D4370, culture
level 0x4B0C60.

**How far a city reaches.** Its culture level = 1, +1 at each of 10, 100, 1,000, 10,000 and 100,000 culture (the base 10 comes
from the rules); at most 6. It claims every tile up to that ring. The culture is what the current owner gathered in that city
(CITY +224 + 4 × owner); the level is stored at CITY +68.

| Ring | Tiles | Needs |
|---|---|---|
| 1 | the 8 next to the city | nothing |
| 2 | the 12 others of the big fat cross | 10 culture |
| 3 | beyond the cross | 100 culture |

Ring of a tile at (dx, dy) in map coordinates: max − ((|dx| + |dy|) / 2 − min + 1) / 2, each division rounded down; max and min
of |dx|, |dy|, wrapped.

**Who gets a tile that several cities claim**, in this order:

1. The city whose ring is the lowest. More culture never beats a lower ring.
2. The city with more culture (the city's own, not the civilization's).
3. The older city.
4. The civilization with more total culture, then the lower player number.

**Special cases**

- Ocean is claimed only in rings 1 and 2; Coast and Sea in every ring.
- Gaps: an unclaimed tile (not Ocean) goes to a civilization that owns both tiles on opposite sides of it, NW and SE or NE and
  SW. If two civilizations qualify, the one with more total culture gets it. A tile gained this way doesn't count for another
  gap.
- Units, roads and who worked the tile first don't count. A city can't work a tile that another civilization owns.

**Checked** against the owner of every tile (TILE +9) on 5 saves: 24,180 of 24,257 owned tiles (99.7%), and 3,091 of 3,119
claimed by more than one civilization (99.1%). In the check, city id stood in for the city's age. The 77 others are not
explained; most are gap tiles.
