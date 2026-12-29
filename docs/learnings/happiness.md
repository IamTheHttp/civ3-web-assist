# Citizens' moods and the largest city without disorder

Transcribed from the GOG exe (`City_recompute_happiness` 0x4BCFF0). It gives the stored happy, content and unhappy counts
in 190 of 191 cities of the player on 5 saves (Rome on the Maya save is one step off), in all 208 AI cities of the Maya,
1140 AD and Patito saves, and in 250/260 and 286/356 AI cities of the WWI and EME mods (cause of the rest not known). The
cause shares (CITY +152..+160) match in 295/295 cities.

## The rule

- Base: of the working citizens (no specialists, no resisters) the first DIFF +68 are content, the others unhappy. Each
  player has their own difficulty: LEAD +28 (you Monarch, the AI civs Regent).
- Content steps C:
  - Buildings: BLDG +180 in their city, +176 for each other city of the owner that has one (+240 bit 4: only cities on the
    same continent). Doubled by a wonder with +132 = the building (Oracle: Temple; Sistine Chapel: Cathedral). Obsolete
    buildings, and great wonders without their government, give nothing.
  - Military units in the city (attack or defence above 0), at most GOVT +508; none while a citizen resists.
  - size / 4 for each enemy at war with negative war weariness points, at most the size.
- Luxury steps L:
  - Slider and specialist luxury / RULE +176 (1).
  - Luxury resources, own and imported, at most 11: 1 step each, or 0, 1, 2, 4, 6, 9, 12, 16, 20, 24, 28, 32 with a
    building with BLDG +236 bit 10 (Marketplace).
  - Minus war weariness (`war-weariness.md`), unhappy faces of buildings (+188, +184), citizens whose civilization you are
    at war with, propaganda (CITY +352), drafting ((CITY +88 − 1) / RULE +164 + 1) and hurrying with citizens
    ((CITY +356 − 1) / RULE +248 + 1); both RULE values are 20 turns.
- If C and L have opposite signs they cancel first. Then each content step makes 1 unhappy citizen content. Luxury steps
  make the content citizens happy first (1 step each), then the unhappy ones (2 steps each); an odd last step makes 1
  unhappy citizen content. Negative luxury steps go the other way.

## Disorder and the largest city

- Disorder (0x4BDFF0): happy < unhappy, checked once a turn for each city. A stored city can have more unhappy than happy
  without the flag until its check (11 AI cities on the Maya save).
- Every step moves happy − unhappy by 1, on a content citizen as on an unhappy one. So the largest city without disorder and
  without specialists has: DIFF content + C + L citizens. 20 luxury steps hold 20 citizens past the content ones: 10 happy
  and 10 unhappy when no content citizen is left to make happy first.
- War weariness grows with the size, so the viewer tries each size. It leaves out the content citizens for enemies that
  declared war, which end with the war, and gives the size with them in the hover text. It keeps the luxury of the slider
  as it is: more citizens on tiles would add some.
