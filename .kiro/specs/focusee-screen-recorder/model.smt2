; Formal model: CameraEngine viewport state at an arbitrary Source_Time.
; Domain chosen for verification: the interaction of Requirement 7 (follow) and
; Requirement 8 (zoom transitions), where contradictions/gaps are most likely.
;
; We classify the current moment into a "region" relative to the zoom segments,
; and encode each acceptance criterion as a named implication from inputs to the
; camera outputs (scale, centerMode). The verification tool then checks these ACs
; for consistency, completeness, and conflicts.

(set-logic QF_LIRA)

;; ---------------------------------------------------------------------------
;; Inputs (symbolic description of "the current moment")
;; ---------------------------------------------------------------------------
; region: where the current time sits relative to zoom segments
;   0 = OutsideFar  : not in any segment, and no adjacent segment within 1.0s
;   1 = Enter       : inside a segment, during its enter transition
;   2 = Hold        : inside a segment, past enter and before exit
;   3 = Exit        : inside a segment, during its exit transition
;   4 = ShortGap    : not in any segment, but between two segments <= 1.0s apart
(declare-const region Int)

; focusMode of the active segment: 0 = Follow, 1 = Fixed
(declare-const focusMode Int)

; whether the smoothed cursor currently lies inside the Viewport dead zone
(declare-const inDeadZone Bool)

; whether the next segment begins within 1.0s of the current segment's end
(declare-const nearNext Bool)

; the active (or adjacent) segment's target zoom factor, in [1.1, 5.0]
(declare-const segScale Real)

;; ---------------------------------------------------------------------------
;; Outputs (the camera state the engine must produce)
;; ---------------------------------------------------------------------------
; scale: the Viewport zoom factor at this moment
(declare-const scale Real)

; centerMode: how the Viewport center is determined
;   0 = ScreenCenter   (centered, no zoom)
;   1 = FollowCursor   (center tracks the smoothed cursor)
;   2 = FixedPoint     (center pinned to the segment's focus)
;   3 = Interpolating  (center moving between two anchors during a transition)
;   4 = HoldPrevious   (center frozen at its last target; dead-zone behavior)
(declare-const centerMode Int)

;; ---------------------------------------------------------------------------
;; Domain constraints
;; ---------------------------------------------------------------------------
(assert (and (>= region 0) (<= region 4)))
(assert (or (= focusMode 0) (= focusMode 1)))
(assert (and (>= segScale (/ 11 10)) (<= segScale 5)))
(assert (and (>= centerMode 0) (<= centerMode 4)))
(assert (and (>= scale 1) (<= scale 5)))

;; ---------------------------------------------------------------------------
;; Acceptance criteria as named implications
;; ---------------------------------------------------------------------------

; AC R7.2: while NOT inside any zoom segment, the Viewport is scale 1.0 and
; centered on the screen. "Not in any segment" literally covers both OutsideFar
; and the ShortGap between two adjacent segments.
(assert (! (=> (or (= region 0) (= region 4))
               (and (= scale 1) (= centerMode 0)))
           :named R7_2_outside))

; AC R7.3 (scale): while in the Hold phase of a segment, scale equals the
; segment's target factor.
(assert (! (=> (= region 2) (= scale segScale))
           :named R7_3_hold_scale))

; AC R7.3 (center): Hold + Follow + cursor outside dead zone -> follow cursor.
(assert (! (=> (and (= region 2) (= focusMode 0) (not inDeadZone))
               (= centerMode 1))
           :named R7_3_follow_center))

; AC R7.4: Hold + Follow + cursor inside dead zone -> target unchanged (hold).
(assert (! (=> (and (= region 2) (= focusMode 0) inDeadZone)
               (= centerMode 4))
           :named R7_4_deadzone_hold))

; AC R7.5: Hold + Fixed -> center pinned to the segment focus.
(assert (! (=> (and (= region 2) (= focusMode 1))
               (= centerMode 2))
           :named R7_5_fixed_center))

; AC R8.1: during the Enter transition, scale rises from 1.0 toward the segment
; factor (strictly above 1.0, at most the factor) and the center interpolates.
(assert (! (=> (= region 1)
               (and (> scale 1) (<= scale segScale) (= centerMode 3)))
           :named R8_1_enter))

; AC R8.2: during the Exit transition of an isolated segment, scale falls back
; toward 1.0 (still above 1.0 mid-transition) and the center interpolates.
(assert (! (=> (and (= region 3) (not nearNext))
               (and (> scale 1) (< scale segScale) (= centerMode 3)))
           :named R8_2_exit))

; AC R8.5 (exit chaining): when the next segment starts within 1.0s, the exit
; does NOT return to 1.0; scale stays above 1.0 and the center interpolates
; toward the next segment's target.
(assert (! (=> (and (= region 3) nearNext)
               (and (> scale 1) (= centerMode 3)))
           :named R8_5_exit_chain))

; AC R8.5 (short-gap chaining): in the ShortGap between two adjacent segments
; (<= 1.0s apart), the camera must NOT return to 1.0; scale stays above 1.0 and
; the center interpolates between the two segments.
(assert (! (=> (= region 4)
               (and (> scale 1) (= centerMode 3)))
           :named R8_5_shortgap_chain))

(check-sat)
