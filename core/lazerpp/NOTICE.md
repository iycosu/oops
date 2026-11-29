# Notice for `core/lazerpp`

The code in this folder is a Python translation of parts of osu! (lazer) and
osu!framework, made for oO!ps so that the app can work out pp on the player's
own PC. It follows osu! release `2026.1117.0-lazer`.

oO!ps has no affiliation with ppy. The numbers this code gives are an
estimate, not official pp.

The translated parts are:

- `osu.Game.Rulesets.Osu/Difficulty` (difficulty and performance calculation)
- `osu.Game/Rulesets/Difficulty` (skill base classes and utilities)
- the beatmap decoding, slider path, slider event and stacking code those rely on
- `osu.Framework/Utils/PathApproximator.cs` and `CircularArcProperties.cs`

Both projects are under the MIT licence, reproduced below as it requires.

---

Copyright (c) 2025 ppy Pty Ltd <contact@ppy.sh>.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
