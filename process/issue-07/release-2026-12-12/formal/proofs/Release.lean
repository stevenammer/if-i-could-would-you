import Ledger

/- Extra release obligations, independent of product sources. The extension deliberately
   reuses the actual operations of the original model. No assumptions about DB scheduling. -/
namespace Release
open Ledger

/-- First settlement wins. Even after an attempted amount of zero or an oversize amount,
    the next settle with arbitrary a' changes neither counters nor reservation rows. -/
theorem retry_no_effect (s : State) (k a a' : Nat) :
    settle (settle s k a).1 k a' = ((settle s k a).1, .settleNo) := by
  cases he : Ledger.find k s.res with
  | none => simp [settle, he]
  | some r =>
    by_cases hp : r.state = .reserved
    · apply settle_once _ _ _ (settleRow (min a r.micros) r)
      · simp only [settle, he, hp, ite_true]
        rw [find_update_same k (settleRow (min a r.micros)) (fun _ => rfl), he]
        rfl
      · rfl
    · simp [settle, he, hp]

/-- Reduce an orphan batch to a sequence of guarded settle-at-reserve actions.
    An external timestamp map supplies first starts. Even a wrong map cannot cause
    a cap overrun, but can incorrectly select an old or new started row. -/
def grace : Nat := 1800000

def due (now : Nat) (stamp : Option Nat) (r : Res) : Bool :=
  match stamp with
  | none => false
  | some start => r.started && r.state == .reserved && decide (start + grace < now)

def sweepOne (stamp : Nat → Option Nat) (s : State) (k : Nat) : State :=
  match Ledger.find k s.res with
  | none => s
  | some r => if due s.now (stamp k) r then (settle s k r.micros).1 else s

theorem sweep_safe {c : Caps} {d : Nat → Nat} {s : State}
    (h : Reachable c d s) (stamp : Nat → Option Nat) (ks : List Nat) :
    Reachable c d (ks.foldl (sweepOne stamp) s) := by
  induction ks generalizing s with
  | nil => exact h
  | cons k ks ih =>
    apply ih
    unfold sweepOne
    split
    · exact h
    · rename_i r _
      split
      · exact Reachable.step s (.settle k r.micros) h
      · exact h

theorem sweep_cap {c : Caps} {d : Nat → Nat} {s : State}
    (h : Reachable c d s) (stamp : Nat → Option Nat) (ks : List Nat) (scope : Scope) :
    let t := ks.foldl (sweepOne stamp) s
    t.rsv scope + t.stl scope ≤ c.limit scope :=
  safety (sweep_safe h stamp ks) scope

theorem sweep_unstarted (s : State) (k : Nat) (r : Res) (stamp : Nat → Option Nat)
    (he : Ledger.find k s.res = some r) (hu : r.started = false) :
    sweepOne stamp s k = s := by
  cases hs : stamp k <;> simp [sweepOne, he, hs, due, hu]

theorem sweep_boundary (s : State) (k : Nat) (r : Res) (stamp : Nat → Option Nat)
    (he : Ledger.find k s.res = some r) (start : Nat) (hs : stamp k = some start)
    (ht : s.now = start + grace) :
    sweepOne stamp s k = s := by
  simp [sweepOne, he, hs, due, ht]

theorem sweep_full (s : State) (k : Nat) (r : Res) (stamp : Nat → Option Nat)
    (he : Ledger.find k s.res = some r) (hd : due s.now (stamp k) r = true) :
    Ledger.find k (sweepOne stamp s k).res = some (settleRow r.micros r) ∧
    ∀ a, settle (sweepOne stamp s k) k a = (sweepOne stamp s k, .settleNo) := by
  have hp : r.state = .reserved := by
    cases hs : stamp k <;> simp [due, hs] at hd
    exact hd.1.2
  simp only [sweepOne, he, hd, ite_true]
  constructor
  · simp only [settle, he, hp, ite_true, Nat.min_self]
    rw [find_update_same k (settleRow r.micros) (fun _ => rfl), he]
    rfl
  · exact fun a => retry_no_effect s k r.micros a

/-- An ordinary settlement followed by an orphan attempt can't change its charge. -/
theorem sweep_after_settle (s : State) (k a : Nat) (stamp : Nat → Option Nat) :
    sweepOne stamp (settle s k a).1 k = (settle s k a).1 := by
  unfold sweepOne
  split
  · rfl
  · split
    · rw [retry_no_effect]
    · rfl

/-- Witness: there is a successful reserve and start, followed by an actual sweep
    one millisecond beyond grace, and a duplicate settlement then fails. -/
theorem sweep_witness :
    let s := run demoCaps demoDay (State.init 0)
      [.reserve 1 .reader 1 1 600, .markStarted 1, .tick 1800001]
    let t := sweepOne (fun _ => some 0) s 1
    s.rsv .total = 600 ∧ t.stl .total = 600 ∧ t.rsv .total = 0 ∧
    (settle t 1 50).2 = .settleNo := by decide

/-- Stage totals after a transaction re-reads both settled and held spend.
    No claim that an unguarded pair of DB reads is equivalent to this model. -/
def charge (cap used a : Nat) : Nat :=
  if used + a ≤ cap then used + a else used

theorem locked_competition (cap used a b : Nat) (h : used ≤ cap) :
    charge cap (charge cap used a) b ≤ cap ∧
    charge cap (charge cap used b) a ≤ cap := by
  unfold charge
  repeat' split
  all_goals omega

theorem locked_one_wins (cap used a b : Nat)
    (ha : used + a ≤ cap) (hb : used + b ≤ cap) (both : cap < used + a + b) :
    charge cap (charge cap used a) b = used + a ∧
    charge cap (charge cap used b) a = used + b := by
  simp [charge, ha, hb, Nat.not_le.mpr both, show ¬ used + b + a ≤ cap by omega]

theorem stale_read_overruns :
    let used := 242856
    let a := 7144
    used + a ≤ 250000 ∧ 250000 < used + a + a := by decide

/-- Single proposed plan and approval ticket. An edit increments the current revision.
    A proposal carries the revision at discussion, never the revision at reply time.
    A job copies the ticket at authorization. The provider gate checks the revision
    again at dispatch. Scope equality abstracts the composite session/project identity. -/
structure Ticket where
  owner : Nat
  project : Nat
  revision : Nat
  deriving DecidableEq

structure Flow where
  current : Ticket
  approved : Option Ticket
  queued : Option Ticket
  deriving DecidableEq

def edit (f : Flow) : Flow :=
  { f with current := { f.current with revision := f.current.revision + 1 } }

def authorize (f : Flow) (proposal : Ticket) : Flow :=
  if f.approved = some proposal ∧ proposal = f.current ∧ f.queued = none then
    { f with approved := none, queued := some proposal }
  else f

def maySend (f : Flow) : Bool := decide (f.queued = some f.current)

theorem stale_or_foreign_refused (f : Flow) (t : Ticket)
    (h : t.owner ≠ f.current.owner ∨ t.project ≠ f.current.project ∨ t.revision ≠ f.current.revision) :
    authorize f t = f := by
  have hn : t ≠ f.current := by
    intro eq
    subst t
    simp at h
  simp [authorize, hn]

theorem edit_during_reply (f : Flow) :
    authorize (edit f) f.current = edit f :=
  stale_or_foreign_refused _ _ (Or.inr (Or.inr (Nat.ne_of_lt (Nat.lt_succ_self _))))

theorem single_use (f : Flow) (t : Ticket) :
    authorize (authorize f t) t = authorize f t := by
  unfold authorize
  split
  · simp
  · rfl

theorem authorize_then_edit (f : Flow) (h : f.approved = some f.current) (hq : f.queued = none) :
    let g := authorize f f.current
    g.approved = none ∧ maySend g = true ∧ maySend (edit g) = false := by
  have ne : f.current ≠ { f.current with revision := f.current.revision + 1 } := by
    intro eq
    have := congrArg Ticket.revision eq
    simp at this
  simp [authorize, h, hq, maySend, edit, ne]

theorem flow_witness :
    let t : Ticket := ⟨1, 2, 3⟩
    let f : Flow := ⟨t, some t, none⟩
    maySend (authorize f t) = true ∧ maySend (edit (authorize f t)) = false ∧
    maySend (authorize (edit f) t) = false := by decide
end Release
