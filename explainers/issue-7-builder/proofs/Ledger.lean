/-
  A model of `lib/ledger.mjs`, the spending ledger, as a state machine.

  The real code keeps four kinds of cap rows (total, Eastern day, network per day, person), each with a
  `reserved` and a `settled` counter, plus a `reservations` table. Every exported operation runs as one
  database transaction (or one guarded UPDATE), so we model each operation as one atomic step. Any
  interleaving of concurrent callers is then just some sequence of steps, which `Reachable` covers.

  Money is `Nat` micros (Postgres `bigint` with `CHECK (>= 0)`); `a - b` on `Nat` truncates at zero,
  which is exactly the code's `GREATEST(0, x - b)`. Keys, people, networks and days are `Nat` stand-ins
  for the code's strings. The Eastern day is any function `dayOf` of the clock.

  Core Lean only: no Mathlib, no `sorry`, no new axioms.
-/
namespace Ledger

inductive Payer where
  | reader
  | site
  deriving DecidableEq, Repr

inductive St where
  | reserved
  | settled
  | released
  | expired
  deriving DecidableEq, Repr

/-- One `reservations` row. `started` is `provider_request_started_at IS NOT NULL`. -/
structure Res where
  key : Nat
  payer : Payer
  person : Nat
  net : Nat
  day : Nat
  micros : Nat
  state : St
  started : Bool
  expiresAt : Nat
  actual : Nat
  deriving DecidableEq, Repr

/-- A cap row: `ledger_total`, `ledger_days`, `ledger_network_days`, `ledger_people`. -/
inductive Scope where
  | total
  | day (d : Nat)
  | net (n d : Nat)
  | person (p : Nat)
  deriving DecidableEq, Repr

structure Caps where
  total : Nat
  day : Nat
  network : Nat
  person : Nat
  deriving Repr

def Caps.limit (c : Caps) : Scope → Nat
  | .total => c.total
  | .day _ => c.day
  | .net _ _ => c.network
  | .person _ => c.person

/-- The cap rows a reservation counts against. Site-paid reservations count against
    the network cap (redteam B4) and skip only the person cap
    (`if (payer === 'reader')` guards the person row in `reserve`/`unreserve`). -/
def touches (r : Res) : Scope → Bool
  | .total => true
  | .day d => r.day == d
  | .net n d => r.net == n && r.day == d
  | .person p => r.payer == .reader && r.person == p

structure State where
  now : Nat
  res : List Res
  rsv : Scope → Nat
  stl : Scope → Nat

def State.init (t : Nat) : State := ⟨t, [], fun _ => 0, fun _ => 0⟩

/-- Add `a` to every row the reservation touches. -/
def bump (r : Res) (f : Scope → Nat) (a : Nat) : Scope → Nat :=
  fun s => if touches r s then f s + a else f s

/-- `GREATEST(0, x - a)` on every row the reservation touches. -/
def drop (r : Res) (f : Scope → Nat) (a : Nat) : Scope → Nat :=
  fun s => if touches r s then f s - a else f s

/-- `WHERE idempotency_key = $1` (the key is UNIQUE, so the first match is the only one). -/
def find (k : Nat) : List Res → Option Res
  | [] => none
  | r :: l => if r.key = k then some r else find k l

def updateFirst (k : Nat) (f : Res → Res) : List Res → List Res
  | [] => []
  | r :: l => if r.key = k then f r :: l else r :: updateFirst k f l

/-- `RESERVE_EXPIRY_MS = 3 * 60_000`. -/
def expiryMs : Nat := 180000

/-- `state = 'reserved' AND provider_request_started_at IS NULL AND expires_at < now`. -/
def expirable (t : Nat) (r : Res) : Bool :=
  r.state == .reserved && !r.started && decide (r.expiresAt < t)

def expireOne (t : Nat) (r : Res) : Res :=
  if expirable t r then { r with state := .expired } else r

/-- What a reservation contributes to a row's `reserved_micros` when it's pending. -/
def contrib (s : Scope) (r : Res) : Nat :=
  if r.state = .reserved ∧ touches r s = true then r.micros else 0

def rsum (s : Scope) : List Res → Nat
  | [] => 0
  | r :: l => contrib s r + rsum s l

def esum (t : Nat) (s : Scope) : List Res → Nat
  | [] => 0
  | r :: l => (if expirable t r then contrib s r else 0) + esum t s l

/-- `expireIn`: mark every stale pending row expired and take its reserve back out of each row it
    touched. The code subtracts one reservation at a time with `GREATEST(0, ...)`; on `Nat`,
    `(x - a) - b = x - (a + b)`, so subtracting the sum at once is the same thing. -/
def expire (st : State) : State × Nat :=
  ({ st with res := st.res.map (expireOne st.now), rsv := fun s => st.rsv s - esum st.now s st.res },
   (st.res.filter (expirable st.now)).length)

inductive Reason where
  | duplicate
  | total
  | day
  | network
  | person
  deriving DecidableEq, Repr

/-- The conditional UPDATEs, in the code's fixed order: total, day, network, person.
    Each is `reserved + settled + amount <= limit`. -/
def firstFail (c : Caps) (st : State) (r : Res) : Option Reason :=
  if st.rsv .total + st.stl .total + r.micros ≤ c.total then
    if st.rsv (.day r.day) + st.stl (.day r.day) + r.micros ≤ c.day then
      if st.rsv (.net r.net r.day) + st.stl (.net r.net r.day) + r.micros ≤ c.network then
        if r.payer = .reader then
          if st.rsv (.person r.person) + st.stl (.person r.person) + r.micros ≤ c.person then none
          else some .person
        else none
      else some .network
    else some .day
  else some .total

inductive Out where
  | reserveOk
  | refused (why : Reason)
  | marked (found : Bool)
  | settleOk (micros : Nat)
  | settleNo
  | releaseNo
  | released
  | releaseSettled (ok : Bool) (micros : Nat)
  | expiredCount (n : Nat)
  | ticked
  deriving DecidableEq, Repr

def Out.isOk : Out → Bool
  | .settleOk _ => true
  | _ => false

inductive Op where
  | reserve (key : Nat) (payer : Payer) (person net : Nat) (micros : Nat)
  | markStarted (key : Nat)
  | settle (key : Nat) (actual : Nat)
  | release (key : Nat)
  | expireStale
  | tick (ms : Nat)
  deriving DecidableEq, Repr

/-- `reserve`: one transaction. Expire stale rows, refuse a duplicate key, then the four conditional
    UPDATEs. Any refusal throws inside the transaction, which rolls everything back (including the
    expiry), so a refusal returns the original state. -/
def reserve (c : Caps) (dayOf : Nat → Nat) (st : State) (key : Nat) (payer : Payer)
    (person net micros : Nat) : State × Out :=
  let st1 := (expire st).1
  match find key st1.res with
  | some _ => (st, .refused .duplicate)
  | none =>
    let r : Res := { key, payer, person, net, day := dayOf st.now, micros, state := .reserved,
                     started := false, expiresAt := st.now + expiryMs, actual := 0 }
    match firstFail c st1 r with
    | some why => (st, .refused why)
    | none => ({ st1 with res := r :: st1.res, rsv := bump r st1.rsv micros }, .reserveOk)

/-- `WHERE state = 'reserved' AND (provider_request_started_at IS NOT NULL OR expires_at >= now)`: a pending
    reservation that still holds its room. Equivalently: pending and not expirable right now. -/
def canStart (t : Nat) (x : Res) : Bool :=
  x.state == .reserved && !expirable t x

/-- `markStarted` (fixed Dec 8): sets the started marker only on a reservation that `canStart`; an expired (or
    expirable), released or settled one is refused and nothing changes. -/
def markStarted (st : State) (key : Nat) : State × Out :=
  match find key st.res with
  | none => (st, .marked false)
  | some x =>
    if canStart st.now x = true then
      ({ st with res := updateFirst key (fun r => { r with started := true }) st.res }, .marked true)
    else (st, .marked false)

def settleRow (a : Nat) (r : Res) : Res := { r with state := .settled, actual := a }

/-- `settle` (fixed Dec 8): only a pending reservation settles (`WHERE state = 'reserved'`), and the ledger
    clamps the charge to the reserve (`actual_micros = LEAST(micros, $2)`). It gives the reserve back and adds
    the clamped charge. An expired, released or settled one is a no-op. -/
def settle (st : State) (key a : Nat) : State × Out :=
  match find key st.res with
  | none => (st, .settleNo)
  | some x =>
    if x.state = .reserved then
      ({ st with res := updateFirst key (settleRow (min a x.micros)) st.res,
                 rsv := drop x st.rsv x.micros, stl := bump x st.stl (min a x.micros) },
       .settleOk (min a x.micros))
    else (st, .settleNo)

def releaseRow (r : Res) : Res := { r with state := .released, actual := 0 }

/-- `release`: a started reservation settles at its full reserve (which, through `settle`, only does anything
    if it's still pending); an unstarted pending one gives the reserve back; anything else is a no-op. -/
def release (st : State) (key : Nat) : State × Out :=
  match find key st.res with
  | none => (st, .releaseNo)
  | some x =>
    if x.started = true then
      let p := settle st key x.micros
      (p.1, .releaseSettled p.2.isOk x.micros)
    else if x.state = .reserved then
      ({ st with res := updateFirst key releaseRow st.res,
                 rsv := drop x st.rsv x.micros, stl := bump x st.stl 0 }, .released)
    else (st, .releaseNo)

def step (c : Caps) (dayOf : Nat → Nat) (st : State) : Op → State × Out
  | .reserve k p pe n m => reserve c dayOf st k p pe n m
  | .markStarted k => markStarted st k
  | .settle k a => settle st k a
  | .release k => release st k
  | .expireStale => ((expire st).1, .expiredCount (expire st).2)
  | .tick ms => ({ st with now := st.now + ms }, .ticked)

def run (c : Caps) (dayOf : Nat → Nat) : State → List Op → State
  | st, [] => st
  | st, op :: ops => run c dayOf (step c dayOf st op).1 ops

/-- Every state any sequence of operations reaches from an empty ledger. There is no caller assumption:
    any operation, with any arguments, in any order. -/
inductive Reachable (c : Caps) (dayOf : Nat → Nat) : State → Prop
  | init (t : Nat) : Reachable c dayOf (State.init t)
  | step (st : State) (op : Op) : Reachable c dayOf st → Reachable c dayOf (step c dayOf st op).1

/-! ## Lemmas -/

theorem touches_congr {r r' : Res} (s : Scope) (hp : r'.payer = r.payer) (hn : r'.net = r.net)
    (hd : r'.day = r.day) (hq : r'.person = r.person) : touches r' s = touches r s := by
  cases s <;> simp [touches, hp, hn, hd, hq]

theorem find_mem : ∀ {k : Nat} {l : List Res} {x : Res}, find k l = some x → x ∈ l ∧ x.key = k
  | _, [], _, h => by simp [find] at h
  | k, r :: l, x, h => by
    unfold find at h
    by_cases hk : r.key = k
    · simp [hk] at h; subst h; exact ⟨List.mem_cons_self .., hk⟩
    · simp [hk] at h
      have ⟨hm, hk'⟩ := find_mem h
      exact ⟨List.mem_cons_of_mem _ hm, hk'⟩

theorem find_map_expire (k t : Nat) : ∀ l : List Res,
    find k (l.map (expireOne t)) = (find k l).map (expireOne t)
  | [] => rfl
  | r :: l => by
    have hkey : (expireOne t r).key = r.key := by unfold expireOne; split <;> rfl
    simp only [List.map, find, hkey]
    split
    · rfl
    · exact find_map_expire k t l

theorem find_update_same (k : Nat) (f : Res → Res) (hf : ∀ r, (f r).key = r.key) :
    ∀ l : List Res, find k (updateFirst k f l) = (find k l).map f
  | [] => rfl
  | r :: l => by
    unfold updateFirst find
    by_cases hk : r.key = k
    · simp [hk, hf]
    · simp [hk]; exact find_update_same k f hf l

theorem find_update_other (k k' : Nat) (hne : k' ≠ k) (f : Res → Res) (hf : ∀ r, (f r).key = r.key) :
    ∀ l : List Res, find k (updateFirst k' f l) = find k l
  | [] => rfl
  | r :: l => by
    unfold updateFirst
    by_cases hk : r.key = k'
    · simp [hk, find, hf, hne]
    · simp only [hk, ite_false, find]
      split
      · rfl
      · exact find_update_other k k' hne f hf l

theorem rsum_update (s : Scope) (k : Nat) (f : Res → Res) :
    ∀ (l : List Res) (x : Res), find k l = some x →
      rsum s (updateFirst k f l) + contrib s x = rsum s l + contrib s (f x)
  | [], _, h => by simp [find] at h
  | r :: l, x, h => by
    unfold find at h
    unfold updateFirst
    by_cases hk : r.key = k
    · simp [hk] at h; subst h; simp [hk, rsum]; omega
    · simp [hk] at h
      have ih := rsum_update s k f l x h
      simp [hk, rsum]; omega

theorem contrib_le (s : Scope) (k : Nat) :
    ∀ (l : List Res) (x : Res), find k l = some x → contrib s x ≤ rsum s l
  | [], _, h => by simp [find] at h
  | r :: l, x, h => by
    unfold find at h
    by_cases hk : r.key = k
    · simp [hk] at h; subst h; simp [rsum]
    · simp [hk] at h
      have := contrib_le s k l x h
      simp [rsum]; omega

theorem rsum_expire (s : Scope) (t : Nat) : ∀ l : List Res,
    rsum s l = rsum s (l.map (expireOne t)) + esum t s l
  | [] => rfl
  | r :: l => by
    have ih := rsum_expire s t l
    simp only [List.map, rsum, esum]
    by_cases he : expirable t r = true
    · have : contrib s (expireOne t r) = 0 := by simp [expireOne, he, contrib]
      rw [this]; simp [he]; omega
    · have : expireOne t r = r := by simp [expireOne, he]
      rw [this]; simp [he]; omega

theorem mem_update {k : Nat} {f : Res → Res} : ∀ {l : List Res} {y : Res},
    y ∈ updateFirst k f l → y ∈ l ∨ ∃ x, find k l = some x ∧ y = f x
  | [], _, h => by simp [updateFirst] at h
  | r :: l, y, h => by
    unfold updateFirst at h
    by_cases hk : r.key = k
    · simp [hk] at h
      rcases h with h | h
      · exact Or.inr ⟨r, by simp [find, hk], h⟩
      · exact Or.inl (List.mem_cons_of_mem _ h)
    · simp [hk] at h
      rcases h with h | h
      · exact Or.inl (h ▸ List.mem_cons_self ..)
      · rcases mem_update h with h' | ⟨x, hx, hy⟩
        · exact Or.inl (List.mem_cons_of_mem _ h')
        · exact Or.inr ⟨x, by simp [find, hk, hx], hy⟩

/-! ## The invariant -/

structure Inv (c : Caps) (st : State) : Prop where
  /-- Each row's `reserved_micros` is the sum of the pending reservations that touch it. -/
  acct : ∀ s, st.rsv s = rsum s st.res
  /-- The cap: every row's reserved plus settled stays at or under its limit. -/
  cap : ∀ s, st.rsv s + st.stl s ≤ c.limit s
  /-- A settled reservation never recorded more than it reserved. -/
  settledLe : ∀ r ∈ st.res, r.state = .settled → r.actual ≤ r.micros

theorem inv_init (c : Caps) (t : Nat) : Inv c (State.init t) :=
  ⟨fun _ => rfl, fun _ => Nat.zero_le _, fun _ h => by simp [State.init] at h⟩

theorem inv_expire {c : Caps} {st : State} (h : Inv c st) : Inv c (expire st).1 := by
  refine ⟨fun s => ?_, fun s => ?_, fun r hr hs => ?_⟩
  · have := rsum_expire s st.now st.res
    have := h.acct s
    simp only [expire]; omega
  · have := h.cap s
    simp only [expire]; omega
  · simp only [expire, List.mem_map] at hr
    obtain ⟨y, hy, rfl⟩ := hr
    unfold expireOne at hs ⊢
    by_cases he : expirable st.now y = true
    · simp [he] at hs
    · simp [he] at hs ⊢; exact h.settledLe y hy hs

theorem firstFail_none_iff {c : Caps} {st : State} {r : Res} (h : firstFail c st r = none) :
    st.rsv .total + st.stl .total + r.micros ≤ c.total ∧
    st.rsv (.day r.day) + st.stl (.day r.day) + r.micros ≤ c.day ∧
    st.rsv (.net r.net r.day) + st.stl (.net r.net r.day) + r.micros ≤ c.network ∧
    (r.payer = .reader →
      st.rsv (.person r.person) + st.stl (.person r.person) + r.micros ≤ c.person) := by
  unfold firstFail at h
  repeat' split at h
  all_goals simp_all

theorem firstFail_none {c : Caps} {st : State} {r : Res} (h : firstFail c st r = none)
    (s : Scope) (ht : touches r s = true) : st.rsv s + st.stl s + r.micros ≤ c.limit s := by
  have ⟨h1, h2, h3, h4⟩ := firstFail_none_iff h
  cases s with
  | total => exact h1
  | day d =>
    simp only [touches, beq_iff_eq] at ht; subst ht; exact h2
  | net n d =>
    simp only [touches, Bool.and_eq_true, beq_iff_eq] at ht
    obtain ⟨rfl, rfl⟩ := ht
    exact h3
  | person p =>
    simp only [touches, Bool.and_eq_true, beq_iff_eq] at ht
    obtain ⟨hp, rfl⟩ := ht
    exact h4 hp

theorem inv_reserve {c : Caps} {dayOf : Nat → Nat} {st : State} (h : Inv c st)
    (k : Nat) (p : Payer) (pe n m : Nat) : Inv c (reserve c dayOf st k p pe n m).1 := by
  have h1 := inv_expire h
  unfold reserve
  dsimp only
  split
  · exact h
  · split
    · exact h
    · rename_i hf
      refine ⟨fun s => ?_, fun s => ?_, fun r hr hs => ?_⟩
      · have := h1.acct s
        simp only [rsum, bump, contrib]
        split <;> simp_all <;> omega
      · have := h1.cap s
        simp only [bump]
        split
        · have := firstFail_none hf s (by assumption); simp only at this; omega
        · exact this
      · simp only [List.mem_cons] at hr
        rcases hr with rfl | hr
        · simp at hs
        · exact h1.settledLe r hr hs

theorem inv_markStarted {c : Caps} {st : State} (h : Inv c st) (k : Nat) :
    Inv c (markStarted st k).1 := by
  unfold markStarted
  split
  · exact h
  · rename_i x hx
    split
    · have hc : ∀ s, contrib s { x with started := true } = contrib s x := fun s => by
        have ht : touches { x with started := true } s = touches x s := by cases s <;> rfl
        simp only [contrib, ht]
      refine ⟨fun s => ?_, fun s => h.cap s, fun r hr hs => ?_⟩
      · have hu := rsum_update s k (fun r => { r with started := true }) st.res x hx
        have ha := h.acct s
        rw [hc] at hu; simp only at hu ⊢; omega
      · rcases mem_update hr with hr | ⟨x', hx', rfl⟩
        · exact h.settledLe r hr hs
        · rw [hx] at hx'; cases hx'
          exact h.settledLe x (find_mem hx).1 hs
    · exact h

/-- `settle` keeps the invariant for any amount: the ledger clamps it, so no caller rule is needed. -/
theorem inv_settle {c : Caps} {st : State} (h : Inv c st) (k a : Nat) :
    Inv c (settle st k a).1 := by
  unfold settle
  split
  · exact h
  · rename_i x hx
    split
    · rename_i hst
      have hb : min a x.micros ≤ x.micros := Nat.min_le_right _ _
      have hsr : ∀ s, contrib s (settleRow (min a x.micros) x) = 0 := fun s => by
        simp [contrib, settleRow]
      refine ⟨fun s => ?_, fun s => ?_, fun r hr hs => ?_⟩
      · have hu := rsum_update s k (settleRow (min a x.micros)) st.res x hx
        have := h.acct s
        rw [hsr] at hu
        simp only [drop, contrib, hst, true_and] at hu ⊢
        split <;> simp_all <;> omega
      · have hle := contrib_le s k st.res x hx
        have := h.acct s
        have := h.cap s
        simp only [drop, bump, contrib, hst, true_and] at hle ⊢
        split
        · rename_i ht
          simp only [ht, ite_true] at hle
          omega
        · omega
      · rcases mem_update hr with hr | ⟨x', hx', rfl⟩
        · exact h.settledLe r hr hs
        · rw [hx] at hx'; cases hx'; exact hb
    · exact h

theorem inv_release {c : Caps} {st : State} (h : Inv c st) (k : Nat) :
    Inv c (release st k).1 := by
  unfold release
  split
  · exact h
  · rename_i x hx
    split
    · exact inv_settle h k x.micros
    · split
      · rename_i hns hst
        have hrr : ∀ s, contrib s (releaseRow x) = 0 := fun s => by simp [contrib, releaseRow]
        refine ⟨fun s => ?_, fun s => ?_, fun r hr hs => ?_⟩
        · have hu := rsum_update s k releaseRow st.res x hx
          have := h.acct s
          rw [hrr] at hu
          simp only [drop, contrib, hst, true_and] at hu ⊢
          split <;> simp_all <;> omega
        · have hle := contrib_le s k st.res x hx
          have := h.acct s
          have := h.cap s
          simp only [drop, bump, contrib, hst, true_and] at hle ⊢
          split <;> simp_all <;> omega
        · rcases mem_update hr with hr | ⟨x', hx', rfl⟩
          · exact h.settledLe r hr hs
          · simp [releaseRow] at hs
      · exact h

theorem inv_step {c : Caps} {dayOf : Nat → Nat} {st : State} (h : Inv c st) (op : Op) :
    Inv c (step c dayOf st op).1 := by
  cases op with
  | reserve k p pe n m => exact inv_reserve h k p pe n m
  | markStarted k => exact inv_markStarted h k
  | settle k a => exact inv_settle h k a
  | release k => exact inv_release h k
  | expireStale => exact inv_expire h
  | tick ms => exact ⟨h.acct, h.cap, h.settledLe⟩

theorem reachable_inv {c : Caps} {dayOf : Nat → Nat} {st : State} (h : Reachable c dayOf st) :
    Inv c st := by
  induction h with
  | init t => exact inv_init c t
  | step st op _ ih => exact inv_step ih op

/-! ## The obligations -/

/-- **Safety.** In every reachable state (any operations, any arguments, any order, no caller rule), every
    cap row's reserved plus settled is at most its limit. -/
theorem safety {c : Caps} {dayOf : Nat → Nat} {st : State} (h : Reachable c dayOf st) (s : Scope) :
    st.rsv s + st.stl s ≤ c.limit s :=
  (reachable_inv h).cap s

/-- **Settle never charges above the reserve**, whatever amount the caller hands it: every settled
    reservation in a reachable state recorded at most what it reserved. -/
theorem settled_le_reserved {c : Caps} {dayOf : Nat → Nat} {st : State} (h : Reachable c dayOf st) :
    ∀ r ∈ st.res, r.state = .settled → r.actual ≤ r.micros :=
  (reachable_inv h).settledLe

/-- A single `settle` call charges at most the reservation's reserve, for any requested amount. -/
theorem settle_clamped (st : State) (k a : Nat) (x : Res) (hx : find k st.res = some x) (b : Nat)
    (h : (settle st k a).2 = .settleOk b) : b ≤ x.micros := by
  unfold settle at h
  rw [hx] at h
  simp only at h
  split at h
  · cases h; exact Nat.min_le_right _ _
  · cases h

/-- `settle` on anything but a pending reservation (expired, released or settled) changes nothing. -/
theorem settle_only_pending (st : State) (k a : Nat) (x : Res) (hx : find k st.res = some x)
    (hs : x.state ≠ .reserved) : settle st k a = (st, .settleNo) := by
  simp [settle, hx, hs]

/-- `markStarted` refuses (and changes nothing) unless the reservation is pending and not past its expiry:
    an expired, expirable, released or settled reservation can never start. -/
theorem markStarted_refuses (st : State) (k : Nat) (x : Res) (hx : find k st.res = some x)
    (hn : canStart st.now x = false) : markStarted st k = (st, .marked false) := by
  simp [markStarted, hx, hn]

/-- `release` of a started reservation charges exactly its reserve, never more (no caller amount). -/
theorem release_started_charges_reserve (st : State) (k : Nat) (x : Res)
    (hx : find k st.res = some x) (hs : x.started = true) :
    release st k = ((settle st k x.micros).1, .releaseSettled (settle st k x.micros).2.isOk x.micros) := by
  simp [release, hx, hs]

/-- A reservation settles at most once: settling a settled one changes nothing. -/
theorem settle_once (st : State) (k a : Nat) (x : Res) (hx : find k st.res = some x)
    (hs : x.state = .settled) : settle st k a = (st, .settleNo) :=
  settle_only_pending st k a x hx (by rw [hs]; decide)

theorem expireOne_started (t : Nat) (x : Res) (hs : x.started = true) : expireOne t x = x := by
  simp [expireOne, expirable, hs]

/-- **A started reservation is never released or expired.** Whatever single operation runs, a
    reservation that was started (and not already released or expired) stays started and does not
    become released or expired. Holds for every operation, with no caller assumption. -/
theorem started_never_released_or_expired (c : Caps) (dayOf : Nat → Nat) (st : State) (op : Op)
    (k : Nat) (x : Res) (hx : find k st.res = some x) (hs : x.started = true) :
    ∃ x', find k (step c dayOf st op).1.res = some x' ∧ x'.started = true ∧
      (x'.state = .released → x.state = .released) ∧ (x'.state = .expired → x.state = .expired) := by
  have hexp : find k (expire st).1.res = some x := by
    simp only [expire]; rw [find_map_expire, hx]; simp [expireOne_started _ _ hs]
  -- settle's effect on the row with key k
  have settleCase : ∀ k' a, ∃ x', find k (settle st k' a).1.res = some x' ∧ x'.started = true ∧
      (x'.state = .released → x.state = .released) ∧ (x'.state = .expired → x.state = .expired) := by
    intro k' a
    unfold settle
    split
    · exact ⟨x, hx, hs, id, id⟩
    · rename_i y _
      have hf : ∀ r, (settleRow (min a y.micros) r).key = r.key := fun _ => rfl
      by_cases hk : k' = k
      · subst hk
        have hfind := find_update_same k' (settleRow (min a y.micros)) hf st.res
        rw [hx] at hfind
        split
        · exact ⟨settleRow (min a y.micros) x, hfind, hs, by simp [settleRow], by simp [settleRow]⟩
        · exact ⟨x, hx, hs, id, id⟩
      · have hfind := find_update_other k k' hk (settleRow (min a y.micros)) hf st.res
        rw [hx] at hfind
        split
        · exact ⟨x, hfind, hs, id, id⟩
        · exact ⟨x, hx, hs, id, id⟩
  cases op with
  | reserve k' p pe n m =>
    simp only [step, reserve]
    split
    · exact ⟨x, hx, hs, id, id⟩
    · rename_i hnone
      split
      · exact ⟨x, hx, hs, id, id⟩
      · refine ⟨x, ?_, hs, id, id⟩
        simp only [find]
        split
        · rename_i hkk
          subst hkk; rw [hexp] at hnone; cases hnone
        · exact hexp
  | markStarted k' =>
    simp only [step, markStarted]
    split
    · exact ⟨x, hx, hs, id, id⟩
    · split
      · have hf : ∀ r : Res, ({ r with started := true } : Res).key = r.key := fun _ => rfl
        by_cases hk : k' = k
        · subst hk
          have := find_update_same k' (fun r => { r with started := true }) hf st.res
          rw [hx] at this
          exact ⟨_, this, rfl, id, id⟩
        · have := find_update_other k k' hk (fun r => { r with started := true }) hf st.res
          rw [hx] at this
          exact ⟨x, this, hs, id, id⟩
      · exact ⟨x, hx, hs, id, id⟩
  | settle k' a => exact settleCase k' a
  | release k' =>
    simp only [step, release]
    split
    · exact ⟨x, hx, hs, id, id⟩
    · rename_i y hy
      split
      · exact settleCase k' y.micros
      · rename_i hys
        split
        · have hf : ∀ r, (releaseRow r).key = r.key := fun _ => rfl
          by_cases hk : k' = k
          · subst hk; rw [hx] at hy; cases hy; exact absurd hs hys
          · have := find_update_other k k' hk releaseRow hf st.res
            rw [hx] at this
            exact ⟨x, this, hs, id, id⟩
        · exact ⟨x, hx, hs, id, id⟩
  | expireStale => exact ⟨x, hexp, hs, id, id⟩
  | tick ms => exact ⟨x, hx, hs, id, id⟩

/-- **A refused reserve leaves the state unchanged** (the transaction rolls back, expiry included). -/
theorem refused_unchanged (c : Caps) (dayOf : Nat → Nat) (st : State) (k : Nat) (p : Payer)
    (pe n m : Nat) (why : Reason) (st' : State)
    (h : reserve c dayOf st k p pe n m = (st', .refused why)) : st' = st := by
  unfold reserve at h
  dsimp only at h
  split at h
  · cases h; rfl
  · split at h
    · cases h; rfl
    · cases h

/-! ## The old counterexamples, now refused

Before the Dec 8 fix these three traces breached a cap (1600 on a 1000 cap, and 5000 settled against a 100
reserve). With the fixed operations the late charge is a no-op or is clamped, which `safety` already implies;
these pin down exactly what the fixed code does on each trace. The JS property test replays the same traces on
the real ledger. -/

def demoCaps : Caps := ⟨1000, 1000, 1000, 1000⟩
def demoDay : Nat → Nat := fun _ => 0

def lateSettlePrefix : List Op := [.reserve 1 .reader 1 1 600, .tick 240000, .reserve 2 .reader 2 2 1000]

/-- Reserve 600, let it go stale (4 minutes, never started), a second reserve expires it and takes the whole
    1000 cap. The stale one's late `settle 1 600` is now refused (`settleNo`): total stays at 1000 and
    reservation 1 stays expired, never charged. -/
theorem late_settle_of_expired_is_noop :
    let st0 := run demoCaps demoDay (State.init 0) lateSettlePrefix
    let p := step demoCaps demoDay st0 (.settle 1 600)
    p.2 = .settleNo ∧ p.1.rsv .total + p.1.stl .total = 1000 ∧
      (find 1 p.1.res).map Res.state = some .expired := by decide

def startAfterExpiryPrefix : List Op :=
  [.reserve 1 .reader 1 1 600, .tick 240000, .expireStale, .reserve 2 .reader 2 2 1000]

/-- The `lib/jobs.mjs` path: `markStarted` on the already expired reservation is now refused, so the following
    `release` finds it unstarted and not pending, and does nothing. Total stays at 1000. -/
theorem markStarted_after_expiry_refused :
    let st0 := run demoCaps demoDay (State.init 0) startAfterExpiryPrefix
    let p1 := step demoCaps demoDay st0 (.markStarted 1)
    let p2 := step demoCaps demoDay p1.1 (.release 1)
    p1.2 = .marked false ∧ p2.2 = .releaseNo ∧ p2.1.rsv .total + p2.1.stl .total = 1000 ∧
      (find 1 p2.1.res).map Res.state = some .expired := by decide

/-- `settle` handed 5000 against a 100 reserve now charges 100: the ledger clamps it. -/
theorem settle_above_reserve_clamped :
    let st0 := run demoCaps demoDay (State.init 0) [.reserve 1 .site 0 0 100]
    let p := step demoCaps demoDay st0 (.settle 1 5000)
    p.2 = .settleOk 100 ∧ p.1.stl .total = 100 := by decide

end Ledger

#print axioms Ledger.safety
#print axioms Ledger.settled_le_reserved
