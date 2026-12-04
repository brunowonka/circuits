//! Comprehensive unit and timing tests for `SimEngine` (`STYLE-TEST-001`, `REQ-SIM-001`–`011`, `COMP-001`–`010`).

use sim_core::{
    ByteValue, ComponentId, InputKind, InputPayload, LoadMode, LogicLevel, MemoryAccessError,
    MemoryOffset, NetlistGeneration, NodeCount, NodeId, PokeOutcome, RawComponent,
    RawComponentParams, RawMemoryChunk, RawNetlist, RawPinBinding, SimEngine, StepClockOutcome,
    Tick, TickCount, ValidatedNetlist, VramDirtyState, VramPixelFormat, VramSlot,
};

fn pin(node: u32) -> RawPinBinding {
    RawPinBinding {
        bit_width: 1,
        nodes: vec![node],
    }
}

fn comp(
    id: u64,
    type_id: &str,
    inputs: Vec<RawPinBinding>,
    outputs: Vec<RawPinBinding>,
    params: RawComponentParams,
) -> RawComponent {
    RawComponent {
        id,
        type_id: type_id.to_string(),
        inputs,
        outputs,
        params,
    }
}

fn switch_comp(id: u64, out_node: u32, default_state: u8) -> RawComponent {
    comp(
        id,
        "io_switch",
        vec![],
        vec![pin(out_node)],
        RawComponentParams {
            default_state: Some(default_state),
            ..RawComponentParams::default()
        },
    )
}

fn button_comp(id: u64, out_node: u32) -> RawComponent {
    comp(
        id,
        "io_button",
        vec![],
        vec![pin(out_node)],
        RawComponentParams::default(),
    )
}

fn clock_comp(id: u64, out_node: u32, half_period_ticks: u64) -> RawComponent {
    comp(
        id,
        "io_clock",
        vec![],
        vec![pin(out_node)],
        RawComponentParams {
            half_period_ticks: Some(half_period_ticks),
            ..RawComponentParams::default()
        },
    )
}

fn led_comp(id: u64, in_node: u32) -> RawComponent {
    comp(
        id,
        "io_led",
        vec![pin(in_node)],
        vec![],
        RawComponentParams::default(),
    )
}

fn gate1_comp(id: u64, type_id: &str, in_node: u32, out_node: u32) -> RawComponent {
    comp(
        id,
        type_id,
        vec![pin(in_node)],
        vec![pin(out_node)],
        RawComponentParams::default(),
    )
}

fn gate2_comp(id: u64, type_id: &str, a: u32, b: u32, out_node: u32) -> RawComponent {
    comp(
        id,
        type_id,
        vec![pin(a), pin(b)],
        vec![pin(out_node)],
        RawComponentParams::default(),
    )
}

fn build_netlist(
    gen: u32,
    node_count: u32,
    components: Vec<RawComponent>,
) -> Result<ValidatedNetlist, String> {
    ValidatedNetlist::try_from(RawNetlist {
        schema_version: 1,
        netlist_generation: gen,
        node_count,
        components,
    })
    .map_err(|err| err.to_string())
}

fn lvl(bit: u8) -> LogicLevel {
    if bit == 0 {
        LogicLevel::Low
    } else {
        LogicLevel::High
    }
}

#[test]
fn unloaded_engine_defaults_and_safe_no_ops() {
    let mut engine = SimEngine::default();
    assert_eq!(engine.current_tick(), Tick(0));
    assert_eq!(engine.node_count(), NodeCount(0));
    assert_eq!(engine.netlist_generation(), None);
    assert_eq!(engine.node_state(NodeId(0)), None);

    assert_eq!(
        engine.apply_input_poke(
            ComponentId(1),
            InputKind::ButtonSet,
            InputPayload::Bit(LogicLevel::High)
        ),
        PokeOutcome::Ignored
    );
    assert_eq!(
        engine.apply_input_poke(
            ComponentId(1),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::High)
        ),
        PokeOutcome::Ignored
    );
    assert_eq!(
        engine.apply_input_poke(
            ComponentId(1),
            InputKind::ByteSet,
            InputPayload::Byte(ByteValue(42))
        ),
        PokeOutcome::Ignored
    );
    assert_eq!(
        engine.step_clock_edge(TickCount(10)),
        (StepClockOutcome::NoClocks, TickCount(0), Tick(0))
    );

    let mut buf = [1_u8, 1_u8, 1_u8];
    engine.copy_node_states_to(&mut buf);
    assert_eq!(buf, [0, 0, 0]);

    assert_eq!(engine.step_single_tick(), Tick(1));
    assert_eq!(engine.advance_ticks(TickCount(5)), Tick(6));
    assert_eq!(engine.reset(&[ComponentId(1)]), Tick(0));
    assert_eq!(engine.node_count(), NodeCount(0));
    assert_eq!(engine.netlist_generation(), None);
}

#[test]
fn comp_001_to_006_exhaustive_truth_tables_and_tick0_settling() -> Result<(), String> {
    // gate_not: 0 -> 1, 1 -> 0
    for a in [0_u8, 1_u8] {
        let net = build_netlist(
            1,
            2,
            vec![switch_comp(1, 0, a), gate1_comp(2, "gate_not", 0, 1)],
        )?;
        let mut engine = SimEngine::new();
        engine.load_netlist(net, LoadMode::ColdReset, &[]);

        // At Tick(0), switch output is live while gate output starts Low.
        assert_eq!(engine.current_tick(), Tick(0));
        assert_eq!(engine.node_state(NodeId(0)), Some(lvl(a)));
        assert_eq!(engine.node_state(NodeId(1)), Some(LogicLevel::Low));

        assert_eq!(engine.step_single_tick(), Tick(1));
        assert_eq!(engine.node_state(NodeId(1)), Some(lvl(a ^ 1)));
    }

    // 2-input gates: and, nand, or, nor, xor
    let gate_cases: [(&str, [u8; 4]); 5] = [
        ("gate_and", [0, 0, 0, 1]),
        ("gate_nand", [1, 1, 1, 0]),
        ("gate_or", [0, 1, 1, 1]),
        ("gate_nor", [1, 0, 0, 0]),
        ("gate_xor", [0, 1, 1, 0]),
    ];

    for (type_id, expected_table) in gate_cases {
        for a in [0_u8, 1_u8] {
            for b in [0_u8, 1_u8] {
                let idx = usize::from(a) * 2 + usize::from(b);
                let expected = expected_table
                    .get(idx)
                    .copied()
                    .ok_or_else(|| "table index out of bounds".to_string())?;
                let net = build_netlist(
                    1,
                    3,
                    vec![
                        switch_comp(1, 0, a),
                        switch_comp(2, 1, b),
                        gate2_comp(3, type_id, 0, 1, 2),
                    ],
                )?;
                let mut engine = SimEngine::new();
                engine.load_netlist(net, LoadMode::ColdReset, &[]);
                assert_eq!(engine.node_state(NodeId(2)), Some(LogicLevel::Low));

                assert_eq!(engine.step_single_tick(), Tick(1));
                assert_eq!(
                    engine.node_state(NodeId(2)),
                    Some(lvl(expected)),
                    "{type_id}({a}, {b}) expected {expected}"
                );
            }
        }
    }
    Ok(())
}

#[test]
fn undriven_nodes_default_low_and_shared_input_fanout_deduplicated() -> Result<(), String> {
    // Nodes 0, 1 are undriven; gates read them as Low.
    // Also test a gate with a == b (same node wired to both inputs).
    let net = build_netlist(
        1,
        10,
        vec![
            gate1_comp(1, "gate_not", 0, 2),
            gate2_comp(2, "gate_and", 0, 1, 3),
            gate2_comp(3, "gate_nand", 0, 1, 4),
            gate2_comp(4, "gate_or", 0, 1, 5),
            gate2_comp(5, "gate_nor", 0, 1, 6),
            gate2_comp(6, "gate_xor", 0, 1, 7),
            switch_comp(7, 8, 0),
            gate2_comp(8, "gate_and", 8, 8, 9),
        ],
    )?;
    let mut engine = SimEngine::new();
    engine.load_netlist(net, LoadMode::ColdReset, &[]);
    assert_eq!(engine.node_state(NodeId(0)), Some(LogicLevel::Low));
    assert_eq!(engine.node_state(NodeId(1)), Some(LogicLevel::Low));
    assert_eq!(engine.node_state(NodeId(10)), None);

    assert_eq!(engine.step_single_tick(), Tick(1));
    assert_eq!(engine.node_state(NodeId(2)), Some(LogicLevel::High));
    assert_eq!(engine.node_state(NodeId(3)), Some(LogicLevel::Low));
    assert_eq!(engine.node_state(NodeId(4)), Some(LogicLevel::High));
    assert_eq!(engine.node_state(NodeId(5)), Some(LogicLevel::Low));
    assert_eq!(engine.node_state(NodeId(6)), Some(LogicLevel::High));
    assert_eq!(engine.node_state(NodeId(7)), Some(LogicLevel::Low));
    assert_eq!(engine.node_state(NodeId(9)), Some(LogicLevel::Low));

    assert_eq!(
        engine.apply_input_poke(
            ComponentId(7),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::High)
        ),
        PokeOutcome::Applied
    );
    assert_eq!(engine.step_single_tick(), Tick(2));
    assert_eq!(engine.node_state(NodeId(9)), Some(LogicLevel::High));
    Ok(())
}

#[test]
fn multi_level_combinational_chain_ripples_one_tick_per_gate() -> Result<(), String> {
    // sw(1)->n0 -> NOT->n2, sw(1)->n1
    // AND(n2, n1)->n3, XOR(n3, n1)->n4, OR(n4, n2)->n5
    // At Tick(0): n0=1, n1=1, all gates=0.
    // Tick(1): NOT=0 (already 0), AND=0, XOR=1 (0^1=1), OR=0.
    // Wait: let's make sw0(0)->n0, sw1(1)->n1 so every stage flips cleanly!
    // Tick(0): n0=0, n1=1, n2=0, n3=0, n4=0, n5=0
    // Tick(1): NOT(0)->n2=1, XOR(n3=0, n1=1)->n4=1
    // Better: pure linear chain starting with sw(0)->n0:
    // n0 -> NOT -> n2 -> AND(n2, n1=1) -> n3 -> XOR(n3, n0=0) -> n4 -> OR(n4, n0=0) -> n5
    // Tick(0): n0=0, n1=1, n2=0, n3=0, n4=0, n5=0
    // Tick(1): n2=1 (n3=0, n4=0, n5=0)
    // Tick(2): n3=1 (n4=0, n5=0)
    // Tick(3): n4=1 (n5=0)
    // Tick(4): n5=1
    let net = build_netlist(
        1,
        6,
        vec![
            switch_comp(1, 0, 0),
            switch_comp(2, 1, 1),
            gate1_comp(3, "gate_not", 0, 2),
            gate2_comp(4, "gate_and", 2, 1, 3),
            gate2_comp(5, "gate_xor", 3, 0, 4),
            gate2_comp(6, "gate_or", 4, 0, 5),
        ],
    )?;
    let mut engine = SimEngine::new();
    engine.load_netlist(net, LoadMode::ColdReset, &[]);

    assert_eq!(engine.node_state(NodeId(2)), Some(LogicLevel::Low));
    assert_eq!(engine.node_state(NodeId(3)), Some(LogicLevel::Low));
    assert_eq!(engine.node_state(NodeId(4)), Some(LogicLevel::Low));
    assert_eq!(engine.node_state(NodeId(5)), Some(LogicLevel::Low));

    assert_eq!(engine.step_single_tick(), Tick(1));
    assert_eq!(engine.node_state(NodeId(2)), Some(LogicLevel::High));
    assert_eq!(engine.node_state(NodeId(3)), Some(LogicLevel::Low));
    assert_eq!(engine.node_state(NodeId(4)), Some(LogicLevel::Low));
    assert_eq!(engine.node_state(NodeId(5)), Some(LogicLevel::Low));

    assert_eq!(engine.step_single_tick(), Tick(2));
    assert_eq!(engine.node_state(NodeId(3)), Some(LogicLevel::High));
    assert_eq!(engine.node_state(NodeId(4)), Some(LogicLevel::Low));
    assert_eq!(engine.node_state(NodeId(5)), Some(LogicLevel::Low));

    assert_eq!(engine.step_single_tick(), Tick(3));
    assert_eq!(engine.node_state(NodeId(4)), Some(LogicLevel::High));
    assert_eq!(engine.node_state(NodeId(5)), Some(LogicLevel::Low));

    assert_eq!(engine.step_single_tick(), Tick(4));
    assert_eq!(engine.node_state(NodeId(5)), Some(LogicLevel::High));
    Ok(())
}

#[test]
fn io_button_held_on_reset_and_zero_delay_pokes() -> Result<(), String> {
    let net = build_netlist(
        1,
        5,
        vec![
            button_comp(10, 0),
            button_comp(11, 1),
            switch_comp(12, 2, 0),
            gate1_comp(13, "gate_not", 0, 3),
            led_comp(14, 3),
        ],
    )?;
    let mut engine = SimEngine::new();
    // Includes unknown ID (999) and non-button ID (12) which must be ignored safely.
    engine.load_netlist(
        net,
        LoadMode::ColdReset,
        &[ComponentId(10), ComponentId(999), ComponentId(12)],
    );
    assert_eq!(engine.node_state(NodeId(0)), Some(LogicLevel::High));
    assert_eq!(engine.node_state(NodeId(1)), Some(LogicLevel::Low));
    assert_eq!(engine.node_state(NodeId(2)), Some(LogicLevel::Low));
    assert_eq!(engine.node_state(NodeId(3)), Some(LogicLevel::Low));

    assert_eq!(engine.step_single_tick(), Tick(1));
    // NOT(btn10=1) -> 0
    assert_eq!(engine.node_state(NodeId(3)), Some(LogicLevel::Low));

    // Release btn10 at 0 delay (tick stays 1).
    assert_eq!(
        engine.apply_input_poke(
            ComponentId(10),
            InputKind::ButtonSet,
            InputPayload::Bit(LogicLevel::Low)
        ),
        PokeOutcome::Applied
    );
    assert_eq!(engine.current_tick(), Tick(1));
    assert_eq!(engine.node_state(NodeId(0)), Some(LogicLevel::Low));
    assert_eq!(engine.node_state(NodeId(3)), Some(LogicLevel::Low));

    assert_eq!(engine.step_single_tick(), Tick(2));
    assert_eq!(engine.node_state(NodeId(3)), Some(LogicLevel::High));
    Ok(())
}

#[test]
fn io_clock_half_period_one_and_five_with_downstream_not_and_led() -> Result<(), String> {
    // Half-period 1 clock: 0,1,0,1,...
    let net1 = build_netlist(1, 1, vec![clock_comp(1, 0, 1)])?;
    let mut eng1 = SimEngine::new();
    eng1.load_netlist(net1, LoadMode::ColdReset, &[]);
    let mut observed = Vec::new();
    for _ in 0..6 {
        observed.push(eng1.node_state(NodeId(0)));
        eng1.step_single_tick();
    }
    assert_eq!(
        observed,
        vec![
            Some(LogicLevel::Low),
            Some(LogicLevel::High),
            Some(LogicLevel::Low),
            Some(LogicLevel::High),
            Some(LogicLevel::Low),
            Some(LogicLevel::High),
        ]
    );

    // Half-period 5 clock driving gate_not -> io_led
    let net5 = build_netlist(
        1,
        2,
        vec![
            clock_comp(1, 0, 5),
            gate1_comp(2, "gate_not", 0, 1),
            led_comp(3, 1),
        ],
    )?;
    let mut eng5 = SimEngine::new();
    eng5.load_netlist(net5, LoadMode::ColdReset, &[]);
    assert_eq!(eng5.step_single_tick(), Tick(1));
    assert_eq!(eng5.node_state(NodeId(1)), Some(LogicLevel::High));

    eng5.advance_ticks(TickCount(3));
    assert_eq!(eng5.current_tick(), Tick(4));
    assert_eq!(eng5.node_state(NodeId(0)), Some(LogicLevel::Low));
    assert_eq!(eng5.node_state(NodeId(1)), Some(LogicLevel::High));

    assert_eq!(eng5.step_single_tick(), Tick(5));
    assert_eq!(eng5.node_state(NodeId(0)), Some(LogicLevel::High));
    assert_eq!(eng5.node_state(NodeId(1)), Some(LogicLevel::High));

    assert_eq!(eng5.step_single_tick(), Tick(6));
    assert_eq!(eng5.node_state(NodeId(0)), Some(LogicLevel::High));
    assert_eq!(eng5.node_state(NodeId(1)), Some(LogicLevel::Low));

    eng5.advance_ticks(TickCount(4));
    assert_eq!(eng5.current_tick(), Tick(10));
    assert_eq!(eng5.node_state(NodeId(0)), Some(LogicLevel::Low));
    Ok(())
}

#[test]
fn async_feedback_one_gate_not_self_loop_and_three_gate_rings() -> Result<(), String> {
    // 1-gate NOT self-loop: 0 -> 1 -> 0 -> 1 ...
    let net_self = build_netlist(1, 1, vec![gate1_comp(1, "gate_not", 0, 0)])?;
    let mut eng_self = SimEngine::new();
    eng_self.load_netlist(net_self, LoadMode::ColdReset, &[]);
    for expected_tick in 0..=10_u64 {
        let expected_lvl = if expected_tick % 2 == 0 {
            LogicLevel::Low
        } else {
            LogicLevel::High
        };
        assert_eq!(eng_self.current_tick(), Tick(expected_tick));
        assert_eq!(eng_self.node_state(NodeId(0)), Some(expected_lvl));
        eng_self.step_single_tick();
    }

    // Symmetric 3-gate NOT ring: (0,0,0) <-> (1,1,1)
    let net_sym = build_netlist(
        1,
        3,
        vec![
            gate1_comp(1, "gate_not", 2, 0),
            gate1_comp(2, "gate_not", 0, 1),
            gate1_comp(3, "gate_not", 1, 2),
        ],
    )?;
    let mut eng_sym = SimEngine::new();
    eng_sym.load_netlist(net_sym, LoadMode::ColdReset, &[]);
    assert_eq!(eng_sym.step_single_tick(), Tick(1));
    assert_eq!(
        [
            eng_sym.node_state(NodeId(0)),
            eng_sym.node_state(NodeId(1)),
            eng_sym.node_state(NodeId(2)),
        ],
        [Some(LogicLevel::High); 3]
    );
    assert_eq!(eng_sym.step_single_tick(), Tick(2));
    assert_eq!(
        [
            eng_sym.node_state(NodeId(0)),
            eng_sym.node_state(NodeId(1)),
            eng_sym.node_state(NodeId(2)),
        ],
        [Some(LogicLevel::Low); 3]
    );

    // Symmetry-broken 6-tick travelling-wave ring: sw(0)->n0, NAND(n0,n3)->n1, NOT(n1)->n2, NOT(n2)->n3
    let net_wave = build_netlist(
        1,
        4,
        vec![
            switch_comp(1, 0, 0),
            gate2_comp(2, "gate_nand", 0, 3, 1),
            gate1_comp(3, "gate_not", 1, 2),
            gate1_comp(4, "gate_not", 2, 3),
        ],
    )?;
    let mut eng_wave = SimEngine::new();
    eng_wave.load_netlist(net_wave, LoadMode::ColdReset, &[]);
    eng_wave.advance_ticks(TickCount(3));
    assert_eq!(eng_wave.node_state(NodeId(1)), Some(LogicLevel::High));
    assert_eq!(eng_wave.node_state(NodeId(2)), Some(LogicLevel::Low));
    assert_eq!(eng_wave.node_state(NodeId(3)), Some(LogicLevel::High));

    assert_eq!(
        eng_wave.apply_input_poke(
            ComponentId(1),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::High)
        ),
        PokeOutcome::Applied
    );
    let mut trace = Vec::new();
    for _ in 0..6 {
        eng_wave.step_single_tick();
        trace.push((
            eng_wave.node_state(NodeId(1)),
            eng_wave.node_state(NodeId(2)),
            eng_wave.node_state(NodeId(3)),
        ));
    }
    assert_eq!(
        trace,
        vec![
            (
                Some(LogicLevel::Low),
                Some(LogicLevel::Low),
                Some(LogicLevel::High)
            ),
            (
                Some(LogicLevel::Low),
                Some(LogicLevel::High),
                Some(LogicLevel::High)
            ),
            (
                Some(LogicLevel::Low),
                Some(LogicLevel::High),
                Some(LogicLevel::Low)
            ),
            (
                Some(LogicLevel::High),
                Some(LogicLevel::High),
                Some(LogicLevel::Low)
            ),
            (
                Some(LogicLevel::High),
                Some(LogicLevel::Low),
                Some(LogicLevel::Low)
            ),
            (
                Some(LogicLevel::High),
                Some(LogicLevel::Low),
                Some(LogicLevel::High)
            ),
        ]
    );
    Ok(())
}

#[test]
fn cross_coupled_nand_and_nor_sr_latches_set_hold_reset() -> Result<(), String> {
    // Active-low NAND SR latch: S_n(1)->n0, R_n(2)->n1, Q=nand(n0,n3)->n2, Q_n=nand(n1,n2)->n3
    let nand_latch = build_netlist(
        1,
        4,
        vec![
            switch_comp(1, 0, 1),
            switch_comp(2, 1, 1),
            gate2_comp(3, "gate_nand", 0, 3, 2),
            gate2_comp(4, "gate_nand", 1, 2, 3),
        ],
    )?;
    let mut eng = SimEngine::new();
    eng.load_netlist(nand_latch, LoadMode::ColdReset, &[]);
    eng.step_single_tick(); // (1,1)
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(3)), Some(LogicLevel::High));

    // Set pulse: S_n = 0 -> step -> S_n = 1 -> settle
    assert_eq!(
        eng.apply_input_poke(
            ComponentId(1),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::Low)
        ),
        PokeOutcome::Applied
    );
    eng.step_single_tick();
    assert_eq!(
        eng.apply_input_poke(
            ComponentId(1),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::High)
        ),
        PokeOutcome::Applied
    );
    eng.advance_ticks(TickCount(5));
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(3)), Some(LogicLevel::Low));

    // Reset pulse: R_n = 0 -> step -> step -> R_n = 1 -> settle
    assert_eq!(
        eng.apply_input_poke(
            ComponentId(2),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::Low)
        ),
        PokeOutcome::Applied
    );
    eng.advance_ticks(TickCount(2));
    assert_eq!(
        eng.apply_input_poke(
            ComponentId(2),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::High)
        ),
        PokeOutcome::Applied
    );
    eng.advance_ticks(TickCount(5));
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::Low));
    assert_eq!(eng.node_state(NodeId(3)), Some(LogicLevel::High));

    // Active-high NOR SR latch: R(1)->n0, S(2)->n1, Q=nor(n0,n3)->n2, Q_n=nor(n1,n2)->n3
    let nor_latch = build_netlist(
        1,
        4,
        vec![
            switch_comp(1, 0, 0),
            switch_comp(2, 1, 1),
            gate2_comp(3, "gate_nor", 0, 3, 2),
            gate2_comp(4, "gate_nor", 1, 2, 3),
        ],
    )?;
    eng.load_netlist(nor_latch, LoadMode::ColdReset, &[]);
    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(3)), Some(LogicLevel::Low));

    // Release S=0 -> holds Q=1, Q_n=0
    assert_eq!(
        eng.apply_input_poke(
            ComponentId(2),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::Low)
        ),
        PokeOutcome::Applied
    );
    eng.advance_ticks(TickCount(4));
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(3)), Some(LogicLevel::Low));

    // Pulse R=1 -> step 2 -> R=0 -> holds Q=0, Q_n=1
    assert_eq!(
        eng.apply_input_poke(
            ComponentId(1),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::High)
        ),
        PokeOutcome::Applied
    );
    eng.advance_ticks(TickCount(2));
    assert_eq!(
        eng.apply_input_poke(
            ComponentId(1),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::Low)
        ),
        PokeOutcome::Applied
    );
    eng.advance_ticks(TickCount(4));
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::Low));
    assert_eq!(eng.node_state(NodeId(3)), Some(LogicLevel::High));
    Ok(())
}

#[test]
fn poke_edge_cases_mismatch_same_level_switch_actuation_and_double_poke() -> Result<(), String> {
    let net = build_netlist(
        1,
        5,
        vec![
            switch_comp(1, 0, 0),
            button_comp(2, 1),
            clock_comp(3, 2, 5),
            gate1_comp(4, "gate_not", 0, 3),
            led_comp(5, 3),
        ],
    )?;
    let mut engine = SimEngine::new();
    engine.load_netlist(net.clone(), LoadMode::ColdReset, &[]);
    engine.step_single_tick(); // gate_not settles High at Tick(1)
    assert_eq!(engine.node_state(NodeId(3)), Some(LogicLevel::High));

    // Mismatches and unknown IDs must be Ignored with zero mutation.
    assert_eq!(
        engine.apply_input_poke(
            ComponentId(99),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::High)
        ),
        PokeOutcome::Ignored
    );
    assert_eq!(
        engine.apply_input_poke(
            ComponentId(1),
            InputKind::ButtonSet,
            InputPayload::Bit(LogicLevel::High)
        ),
        PokeOutcome::Ignored
    );
    assert_eq!(
        engine.apply_input_poke(
            ComponentId(2),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::High)
        ),
        PokeOutcome::Ignored
    );
    assert_eq!(
        engine.apply_input_poke(
            ComponentId(3),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::High)
        ),
        PokeOutcome::Ignored
    );
    assert_eq!(
        engine.apply_input_poke(
            ComponentId(4),
            InputKind::ButtonSet,
            InputPayload::Bit(LogicLevel::High)
        ),
        PokeOutcome::Ignored
    );
    assert_eq!(
        engine.apply_input_poke(
            ComponentId(5),
            InputKind::ButtonSet,
            InputPayload::Bit(LogicLevel::High)
        ),
        PokeOutcome::Ignored
    );

    // Same-tick double poke 0 -> 1 -> 0 while paused leaves gate_not at High on next tick.
    assert_eq!(
        engine.apply_input_poke(
            ComponentId(1),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::High)
        ),
        PokeOutcome::Applied
    );
    assert_eq!(
        engine.apply_input_poke(
            ComponentId(1),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::Low)
        ),
        PokeOutcome::Applied
    );
    assert_eq!(engine.step_single_tick(), Tick(2));
    assert_eq!(engine.node_state(NodeId(3)), Some(LogicLevel::High));

    // Fresh reset at Tick(0): same-level SwitchSet(0) on default_state=0 switch
    // sets has_been_actuated = true unconditionally without enqueueing fanout!
    engine.reset(&[]);
    engine.step_single_tick(); // settle gate_not to High at Tick(1)
    engine.reset(&[]); // back to Tick(0)
                       // Poke switch 1 with Low (same as default_state=0), after settling gate_not at Tick(1) -> wait:
                       // At Tick(0), gate_not is in current_queue; let's test same-level switch actuation at Tick(0) before PreserveState!
    assert_eq!(
        engine.apply_input_poke(
            ComponentId(1),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::Low)
        ),
        PokeOutcome::Applied
    );
    // Hot-reload switch default_state from 0 -> 1 at Tick(0): because has_been_actuated == true, output stays Low!
    let net_edited = build_netlist(
        2,
        5,
        vec![
            switch_comp(1, 0, 1),
            button_comp(2, 1),
            clock_comp(3, 2, 5),
            gate1_comp(4, "gate_not", 0, 3),
            led_comp(5, 3),
        ],
    )?;
    engine.load_netlist(net_edited, LoadMode::PreserveState, &[]);
    assert_eq!(engine.node_state(NodeId(0)), Some(LogicLevel::Low));

    // Verify same-level SwitchSet(0) on quiescent circuit with clock does NOT block step_clock_edge(0) fast-forward.
    let net_quiescent = build_netlist(
        3,
        3,
        vec![
            switch_comp(1, 0, 0),
            gate2_comp(2, "gate_and", 0, 0, 1),
            clock_comp(3, 2, 10),
        ],
    )?;
    engine.load_netlist(net_quiescent, LoadMode::ColdReset, &[]);
    assert_eq!(
        engine.apply_input_poke(
            ComponentId(1),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::Low)
        ),
        PokeOutcome::Applied
    );
    assert_eq!(
        engine.step_clock_edge(TickCount(0)),
        (StepClockOutcome::ClockEdgeReached, TickCount(10), Tick(10))
    );
    Ok(())
}

#[test]
fn preserve_state_hot_reload_sr_latch_renumbering_switches_clocks_and_type_swaps(
) -> Result<(), String> {
    // Latch + switch + button + clock -> renumber nodes & mutate parameters.
    let net1 = build_netlist(
        1,
        7,
        vec![
            switch_comp(1, 0, 0), // R=0
            switch_comp(2, 1, 1), // S=1
            gate2_comp(3, "gate_nor", 0, 3, 2),
            gate2_comp(4, "gate_nor", 1, 2, 3),
            button_comp(5, 4),
            clock_comp(6, 5, 100),
            switch_comp(7, 6, 0),
        ],
    )?;
    let mut eng = SimEngine::new();
    eng.load_netlist(net1, LoadMode::ColdReset, &[ComponentId(5)]);
    // At Tick(0), button 5 is High, switch 7 is Low.
    // Hot-reload at Tick(0): unactuated switch 7 default_state 0 -> 1 updates output to High.
    let net1_edit_t0 = build_netlist(
        2,
        7,
        vec![
            switch_comp(1, 0, 0),
            switch_comp(2, 1, 1),
            gate2_comp(3, "gate_nor", 0, 3, 2),
            gate2_comp(4, "gate_nor", 1, 2, 3),
            button_comp(5, 4),
            clock_comp(6, 5, 100),
            switch_comp(7, 6, 1),
        ],
    )?;
    eng.load_netlist(net1_edit_t0, LoadMode::PreserveState, &[]);
    assert_eq!(eng.current_tick(), Tick(0));
    assert_eq!(eng.node_state(NodeId(4)), Some(LogicLevel::High)); // held_buttons ignored on PreserveState
    assert_eq!(eng.node_state(NodeId(6)), Some(LogicLevel::High));

    // Settle latch to Q=1, Q_n=0, release S=0, advance to Tick(40) (clock remaining = 60).
    eng.step_single_tick();
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.advance_ticks(TickCount(39));
    assert_eq!(eng.current_tick(), Tick(40));
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(3)), Some(LogicLevel::Low));

    // Hot-reload with:
    // - Completely permuted NodeIds for latch (Q->5, Q_n->4, R->3, S->2)
    // - Unactuated switch 7 changed default_state 1 -> 0 at Tick(40) -> keeps High because current_tick != 0!
    // - Clock 6 half_period shortened 100 -> 5 (clamps remaining 60 -> 5)
    // - ComponentId(5) changed from io_button to io_clock(half_period=20) -> fresh Low state!
    // - New gate_not (id 8) added reading node 0 -> schedules Tick(41)
    let net2 = build_netlist(
        3,
        8,
        vec![
            switch_comp(1, 3, 0),
            switch_comp(2, 2, 0),
            gate2_comp(3, "gate_nor", 3, 4, 5),
            gate2_comp(4, "gate_nor", 2, 5, 4),
            clock_comp(5, 0, 20),
            clock_comp(6, 1, 5),
            switch_comp(7, 6, 0),
            gate1_comp(8, "gate_not", 0, 7),
        ],
    )?;
    eng.load_netlist(net2, LoadMode::PreserveState, &[ComponentId(5)]);
    assert_eq!(eng.current_tick(), Tick(40));
    assert_eq!(eng.netlist_generation(), NetlistGeneration::new(3));
    assert_eq!(eng.node_count(), NodeCount(8));
    assert_eq!(eng.node_state(NodeId(5)), Some(LogicLevel::High)); // Q preserved
    assert_eq!(eng.node_state(NodeId(4)), Some(LogicLevel::Low)); // Q_n preserved
    assert_eq!(eng.node_state(NodeId(6)), Some(LogicLevel::High)); // switch 7 kept High at Tick(40)
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::Low)); // comp 5 type changed -> fresh clock Low

    // Tick(41): new gate_not transitions Low -> High, latch stays quiescent.
    assert_eq!(eng.step_single_tick(), Tick(41));
    assert_eq!(eng.node_state(NodeId(7)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(5)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(4)), Some(LogicLevel::Low));

    // Clock 6 had remaining clamped to 5 at Tick(40) -> 4 ticks left at Tick(41) -> toggles at Tick(45).
    let (outcome, advanced, tick) = eng.step_clock_edge(TickCount(0));
    assert_eq!(outcome, StepClockOutcome::ClockEdgeReached);
    assert_eq!(advanced, TickCount(4));
    assert_eq!(tick, Tick(45));
    assert_eq!(eng.node_state(NodeId(1)), Some(LogicLevel::High));

    // Lengthen clock 6 half_period 5 -> 100 while preserving remaining (= 5)
    let net3 = build_netlist(4, 2, vec![clock_comp(6, 0, 100)])?;
    eng.load_netlist(net3, LoadMode::PreserveState, &[]);
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::High));
    let (outcome2, adv2, tick2) = eng.step_clock_edge(TickCount(0));
    assert_eq!(outcome2, StepClockOutcome::ClockEdgeReached);
    assert_eq!(adv2, TickCount(5));
    assert_eq!(tick2, Tick(50));
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::Low));

    // Verify reset restores updated default_state (0) on switch 7 if reloaded & reset.
    let net4 = build_netlist(5, 1, vec![switch_comp(7, 0, 0)])?;
    eng.load_netlist(net4, LoadMode::PreserveState, &[]);
    assert_eq!(eng.reset(&[]), Tick(0));
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::Low));
    Ok(())
}

#[test]
fn fast_forward_step_clock_edge_budgets_and_copy_node_states() -> Result<(), String> {
    // 1. advance_ticks(0) no-op and O(1) u64::MAX fast-forward on clockless circuit.
    let net_quiescent = build_netlist(
        1,
        2,
        vec![switch_comp(1, 0, 1), gate2_comp(2, "gate_and", 0, 0, 1)],
    )?;
    let mut eng = SimEngine::new();
    eng.load_netlist(net_quiescent, LoadMode::ColdReset, &[]);
    assert_eq!(eng.advance_ticks(TickCount(0)), Tick(0));
    assert_eq!(eng.step_single_tick(), Tick(1)); // gate_and settles High
    assert_eq!(eng.node_state(NodeId(1)), Some(LogicLevel::High));
    assert_eq!(eng.advance_ticks(TickCount(u64::MAX)), Tick(u64::MAX));
    assert_eq!(eng.step_single_tick(), Tick(u64::MAX));

    // copy_node_states_to with exact, shorter, and longer buffers.
    let mut exact = [0_u8; 2];
    eng.copy_node_states_to(&mut exact);
    assert_eq!(exact, [1, 1]);

    let mut shorter = [0_u8; 1];
    eng.copy_node_states_to(&mut shorter);
    assert_eq!(shorter, [1]);

    let mut longer = [9_u8; 5];
    eng.copy_node_states_to(&mut longer);
    assert_eq!(longer, [1, 1, 0, 0, 0]);

    // 2. O(1) fast-forward on huge half_period clock (1_000_000_000).
    let net_huge_clk = build_netlist(1, 1, vec![clock_comp(1, 0, 1_000_000_000)])?;
    eng.load_netlist(net_huge_clk, LoadMode::ColdReset, &[]);
    assert_eq!(
        eng.advance_ticks(TickCount(1_000_000_000)),
        Tick(1_000_000_000)
    );
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::High));

    // 3. Multi-clock ordering (6 and 10 -> edges at 6, 10, 12, 18, 20).
    let net_multi = build_netlist(1, 2, vec![clock_comp(1, 0, 6), clock_comp(2, 1, 10)])?;
    eng.load_netlist(net_multi, LoadMode::ColdReset, &[]);
    let mut edge_ticks = Vec::new();
    for _ in 0..5 {
        let (outcome, _adv, tick) = eng.step_clock_edge(TickCount(0));
        assert_eq!(outcome, StepClockOutcome::ClockEdgeReached);
        edge_ticks.push(tick.0);
    }
    assert_eq!(edge_ticks, vec![6, 10, 12, 18, 20]);

    // 4. Multi-input gate_xor driven by two equal-period clocks (zero glitch at edge).
    let net_xor_clks = build_netlist(
        1,
        3,
        vec![
            clock_comp(1, 0, 2),
            clock_comp(2, 1, 2),
            gate2_comp(3, "gate_xor", 0, 1, 2),
        ],
    )?;
    eng.load_netlist(net_xor_clks, LoadMode::ColdReset, &[]);
    for _ in 0..6 {
        eng.step_single_tick();
        assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::Low));
    }

    // 5. step_clock_edge NoClocks (even with budget=0 & active oscillator) & BudgetExhausted.
    let net_osc_no_clk = build_netlist(1, 1, vec![gate1_comp(1, "gate_not", 0, 0)])?;
    eng.load_netlist(net_osc_no_clk, LoadMode::ColdReset, &[]);
    assert_eq!(
        eng.step_clock_edge(TickCount(0)),
        (StepClockOutcome::NoClocks, TickCount(0), Tick(0))
    );

    let net_osc_with_clk = build_netlist(
        1,
        2,
        vec![gate1_comp(1, "gate_not", 0, 0), clock_comp(2, 1, 100)],
    )?;
    eng.load_netlist(net_osc_with_clk, LoadMode::ColdReset, &[]);
    assert_eq!(
        eng.step_clock_edge(TickCount(0)),
        (StepClockOutcome::BudgetExhausted, TickCount(0), Tick(0))
    );
    assert_eq!(
        eng.step_clock_edge(TickCount(10)),
        (StepClockOutcome::BudgetExhausted, TickCount(10), Tick(10))
    );

    // 6. Combinational chain of depth 5 settles within budget=5 before distant clock edge.
    let net_chain = build_netlist(
        1,
        7,
        vec![
            switch_comp(1, 0, 0),
            gate1_comp(2, "gate_not", 0, 1),
            gate1_comp(3, "gate_not", 1, 2),
            gate1_comp(4, "gate_not", 2, 3),
            gate1_comp(5, "gate_not", 3, 4),
            gate1_comp(6, "gate_not", 4, 5),
            clock_comp(7, 6, 50),
        ],
    )?;
    eng.load_netlist(net_chain, LoadMode::ColdReset, &[]);
    assert_eq!(
        eng.step_clock_edge(TickCount(5)),
        (StepClockOutcome::ClockEdgeReached, TickCount(50), Tick(50))
    );
    assert_eq!(eng.node_state(NodeId(6)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(5)), Some(LogicLevel::High));
    Ok(())
}

#[test]
fn idle_queue_masked_fanout_and_preserve_state_step_clock_edge_invariance() -> Result<(), String> {
    // 1. Exact `[StepSingleTick], [], [StepClockEdge(0)]` trace:
    //    io_clock(half_period=2) -> n0, gate_not(n0 -> n1), gate_and(n1, n0 -> n2).
    //    At Tick(1), gate_not transitions Low -> High and enqueues gate_and, whose
    //    eval(1, 0) == Low == current_output (masked no-op in current_queue).
    let net_hp2 = build_netlist(
        1,
        3,
        vec![
            clock_comp(1, 0, 2),
            gate1_comp(2, "gate_not", 0, 1),
            gate2_comp(3, "gate_and", 1, 0, 2),
        ],
    )?;
    let mut untouched = SimEngine::new();
    untouched.load_netlist(net_hp2.clone(), LoadMode::ColdReset, &[]);
    assert_eq!(untouched.step_single_tick(), Tick(1));

    let mut reloaded = untouched.clone();
    reloaded.load_netlist(net_hp2, LoadMode::PreserveState, &[]);

    assert_eq!(
        untouched.step_clock_edge(TickCount(0)),
        (StepClockOutcome::ClockEdgeReached, TickCount(1), Tick(2))
    );
    assert_eq!(
        reloaded.step_clock_edge(TickCount(0)),
        (StepClockOutcome::ClockEdgeReached, TickCount(1), Tick(2))
    );
    assert_eq!(untouched.node_state(NodeId(0)), Some(LogicLevel::High));
    assert_eq!(untouched.node_state(NodeId(1)), Some(LogicLevel::High));
    assert_eq!(untouched.node_state(NodeId(2)), Some(LogicLevel::Low));
    assert_eq!(
        reloaded.node_state(NodeId(0)),
        untouched.node_state(NodeId(0))
    );
    assert_eq!(
        reloaded.node_state(NodeId(1)),
        untouched.node_state(NodeId(1))
    );
    assert_eq!(
        reloaded.node_state(NodeId(2)),
        untouched.node_state(NodeId(2))
    );

    // 2. half_period=5 variant + budget=1 with trailing masked no-op fanout:
    //    gate_not(undriven n3 -> n0), gate_and(n0, undriven n3 -> n1), io_clock(5) -> n2.
    let net_hp5 = build_netlist(
        1,
        4,
        vec![
            gate1_comp(1, "gate_not", 3, 0),
            gate2_comp(2, "gate_and", 0, 3, 1),
            clock_comp(3, 2, 5),
        ],
    )?;
    let mut eng_hp5 = SimEngine::new();
    eng_hp5.load_netlist(net_hp5.clone(), LoadMode::ColdReset, &[]);
    assert_eq!(eng_hp5.step_single_tick(), Tick(1));

    let mut eng_hp5_reloaded = eng_hp5.clone();
    eng_hp5_reloaded.load_netlist(net_hp5.clone(), LoadMode::PreserveState, &[]);

    assert_eq!(
        eng_hp5.step_clock_edge(TickCount(0)),
        (StepClockOutcome::ClockEdgeReached, TickCount(4), Tick(5))
    );
    assert_eq!(
        eng_hp5_reloaded.step_clock_edge(TickCount(0)),
        (StepClockOutcome::ClockEdgeReached, TickCount(4), Tick(5))
    );
    let mut nodes_u = [0_u8; 4];
    let mut nodes_r = [0_u8; 4];
    eng_hp5.copy_node_states_to(&mut nodes_u);
    eng_hp5_reloaded.copy_node_states_to(&mut nodes_r);
    assert_eq!(nodes_u, [1, 0, 1, 0]);
    assert_eq!(nodes_r, nodes_u);

    // Starting at Tick(0) with budget=1: 1 active tick settles gate_not and leaves
    // masked gate_and in current_queue, which clear_idle_queue() fast-forwards past.
    let mut eng_budget1 = SimEngine::new();
    eng_budget1.load_netlist(net_hp5, LoadMode::ColdReset, &[]);
    assert_eq!(
        eng_budget1.step_clock_edge(TickCount(1)),
        (StepClockOutcome::ClockEdgeReached, TickCount(5), Tick(5))
    );
    let mut nodes_b1 = [0_u8; 4];
    eng_budget1.copy_node_states_to(&mut nodes_b1);
    assert_eq!(nodes_b1, [1, 0, 1, 0]);
    Ok(())
}

#[test]
fn idle_queue_double_poke_reverted_does_not_block_step_clock_edge_zero() -> Result<(), String> {
    let net = build_netlist(
        1,
        3,
        vec![
            switch_comp(1, 0, 0),
            gate1_comp(2, "gate_not", 0, 1),
            clock_comp(3, 2, 5),
        ],
    )?;
    let mut untouched = SimEngine::new();
    untouched.load_netlist(net.clone(), LoadMode::ColdReset, &[]);
    assert_eq!(untouched.step_single_tick(), Tick(1));

    // Same-tick 0 -> 1 -> 0 double-poke leaves gate_not in current_queue as a no-op.
    assert_eq!(
        untouched.apply_input_poke(
            ComponentId(1),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::High)
        ),
        PokeOutcome::Applied
    );
    assert_eq!(
        untouched.apply_input_poke(
            ComponentId(1),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::Low)
        ),
        PokeOutcome::Applied
    );

    let mut reloaded = untouched.clone();
    reloaded.load_netlist(net, LoadMode::PreserveState, &[]);

    assert_eq!(
        untouched.step_clock_edge(TickCount(0)),
        (StepClockOutcome::ClockEdgeReached, TickCount(4), Tick(5))
    );
    assert_eq!(
        reloaded.step_clock_edge(TickCount(0)),
        (StepClockOutcome::ClockEdgeReached, TickCount(4), Tick(5))
    );
    assert_eq!(untouched.node_state(NodeId(1)), Some(LogicLevel::High));
    assert_eq!(untouched.node_state(NodeId(2)), Some(LogicLevel::High));
    assert_eq!(reloaded.node_state(NodeId(1)), Some(LogicLevel::High));
    assert_eq!(reloaded.node_state(NodeId(2)), Some(LogicLevel::High));
    Ok(())
}

#[test]
fn advance_ticks_clears_idle_queue_and_advances_epoch_for_subsequent_pokes() -> Result<(), String> {
    // Clockless circuit: io_switch(0) -> n0, gate_not(n0 -> n1), gate_and(n1, n0 -> n2).
    // At Tick(1), gate_and is left in current_queue as a masked no-op with
    // scheduled_epoch[gate_and] == enqueue_epoch.
    let net = build_netlist(
        1,
        3,
        vec![
            switch_comp(1, 0, 0),
            gate1_comp(2, "gate_not", 0, 1),
            gate2_comp(3, "gate_and", 1, 0, 2),
        ],
    )?;
    let mut eng = SimEngine::new();
    eng.load_netlist(net, LoadMode::ColdReset, &[]);

    assert_eq!(eng.step_single_tick(), Tick(1));
    assert_eq!(eng.node_state(NodeId(1)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::Low));

    // O(1) fast-forward clears current_queue AND advances enqueue_epoch so a
    // subsequent poke targeting gate_and is not deduplicated away.
    assert_eq!(eng.advance_ticks(TickCount(5)), Tick(6));

    assert_eq!(
        eng.apply_input_poke(
            ComponentId(1),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::High)
        ),
        PokeOutcome::Applied
    );
    assert_eq!(eng.step_single_tick(), Tick(7));
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(1)), Some(LogicLevel::Low));
    Ok(())
}

#[test]
fn u64_max_tick_saturation_with_active_clocks() -> Result<(), String> {
    // HalfPeriodTicks(u64::MAX) O(1) fast-forward to Tick(u64::MAX - 2), edge at Tick(u64::MAX), then saturate.
    let net_max_hp = build_netlist(1, 1, vec![clock_comp(1, 0, u64::MAX)])?;
    let mut eng = SimEngine::new();
    eng.load_netlist(net_max_hp, LoadMode::ColdReset, &[]);

    assert_eq!(
        eng.advance_ticks(TickCount(u64::MAX - 2)),
        Tick(u64::MAX - 2)
    );
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::Low));

    assert_eq!(
        eng.step_clock_edge(TickCount(0)),
        (
            StepClockOutcome::ClockEdgeReached,
            TickCount(2),
            Tick(u64::MAX)
        )
    );
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::High));

    assert_eq!(eng.advance_ticks(TickCount(10)), Tick(u64::MAX));
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::High));
    Ok(())
}

#[test]
fn step_clock_edge_min_edge_one_with_active_oscillator_budget_zero_vs_one() -> Result<(), String> {
    let net = build_netlist(
        1,
        2,
        vec![gate1_comp(1, "gate_not", 0, 0), clock_comp(2, 1, 10)],
    )?;
    let mut eng = SimEngine::new();
    eng.load_netlist(net, LoadMode::ColdReset, &[]);

    assert_eq!(eng.advance_ticks(TickCount(9)), Tick(9));
    assert_eq!(eng.node_state(NodeId(1)), Some(LogicLevel::Low));

    // At min_edge == 1 with active oscillator, budget=0 exhausts immediately without toggling clock.
    assert_eq!(
        eng.step_clock_edge(TickCount(0)),
        (StepClockOutcome::BudgetExhausted, TickCount(0), Tick(9))
    );
    assert_eq!(eng.node_state(NodeId(1)), Some(LogicLevel::Low));

    // budget=1 executes the 1 active tick and hits the clock edge cleanly.
    assert_eq!(
        eng.step_clock_edge(TickCount(1)),
        (StepClockOutcome::ClockEdgeReached, TickCount(1), Tick(10))
    );
    assert_eq!(eng.node_state(NodeId(1)), Some(LogicLevel::High));
    Ok(())
}

#[test]
fn preserve_state_clock_remaining_one_across_half_period_changes() -> Result<(), String> {
    let net5 = build_netlist(1, 1, vec![clock_comp(1, 0, 5)])?;
    let mut eng = SimEngine::new();
    eng.load_netlist(net5, LoadMode::ColdReset, &[]);

    assert_eq!(eng.advance_ticks(TickCount(4)), Tick(4));
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::Low));

    // Grow half_period 5 -> 10 when ticks_until_next_edge == 1: keeps remaining == 1.
    let net10 = build_netlist(2, 1, vec![clock_comp(1, 0, 10)])?;
    eng.load_netlist(net10, LoadMode::PreserveState, &[]);
    assert_eq!(
        eng.step_clock_edge(TickCount(0)),
        (StepClockOutcome::ClockEdgeReached, TickCount(1), Tick(5))
    );
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::High));

    // Advance 9 ticks so remaining == 1 again, then shrink 10 -> 1 (clamps min 1, no 0-underflow).
    assert_eq!(eng.advance_ticks(TickCount(9)), Tick(14));
    let net1 = build_netlist(3, 1, vec![clock_comp(1, 0, 1)])?;
    eng.load_netlist(net1, LoadMode::PreserveState, &[]);
    assert_eq!(
        eng.step_clock_edge(TickCount(0)),
        (StepClockOutcome::ClockEdgeReached, TickCount(1), Tick(15))
    );
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::Low));
    Ok(())
}

fn pins(start: u32, count: u32) -> Vec<RawPinBinding> {
    (start..start + count).map(pin).collect()
}

fn input8_comp(id: u64, out_start: u32, value: Option<u64>) -> RawComponent {
    comp(
        id,
        "io_input_8",
        vec![],
        pins(out_start, 8),
        RawComponentParams {
            value,
            ..RawComponentParams::default()
        },
    )
}

fn read_byte_nodes(engine: &SimEngine, start: u32) -> u8 {
    let mut acc = 0_u8;
    for i in 0..8_u32 {
        if engine.node_state(NodeId(start + i)) == Some(LogicLevel::High) {
            acc |= 1_u8 << i;
        }
    }
    acc
}

#[test]
fn comp_011_to_014_flip_flops_settle_edges_truth_tables_and_shift_register() -> Result<(), String> {
    // 1. Tick 0->1 settle: Q=0, Q_bar=1; plus Tick(0) clk==1 rising edge capture
    let settle_net = build_netlist(
        1,
        11,
        vec![
            switch_comp(1, 0, 1), // d/s/j/t = 1
            switch_comp(2, 1, 0), // clk = 0
            switch_comp(3, 2, 0), // r/k = 0
            comp(
                4,
                "ff_d",
                vec![pin(0), pin(1)],
                vec![pin(3), pin(4)],
                RawComponentParams::default(),
            ),
            comp(
                5,
                "ff_sr",
                vec![pin(0), pin(1), pin(2)],
                vec![pin(5), pin(6)],
                RawComponentParams::default(),
            ),
            comp(
                6,
                "ff_jk",
                vec![pin(0), pin(1), pin(2)],
                vec![pin(7), pin(8)],
                RawComponentParams::default(),
            ),
            comp(
                7,
                "ff_t",
                vec![pin(0), pin(1)],
                vec![pin(9), pin(10)],
                RawComponentParams::default(),
            ),
        ],
    )?;
    let mut eng = SimEngine::new();
    eng.load_netlist(settle_net, LoadMode::ColdReset, &[]);
    assert_eq!(eng.step_single_tick(), Tick(1));
    for q_node in [3_u32, 5, 7, 9] {
        assert_eq!(eng.node_state(NodeId(q_node)), Some(LogicLevel::Low));
        assert_eq!(eng.node_state(NodeId(q_node + 1)), Some(LogicLevel::High));
    }

    // Tick(0) clk=1 rising edge capture test
    let tick0_clk_high = build_netlist(
        1,
        4,
        vec![
            switch_comp(1, 0, 1),
            switch_comp(2, 1, 1),
            comp(
                3,
                "ff_d",
                vec![pin(0), pin(1)],
                vec![pin(2), pin(3)],
                RawComponentParams::default(),
            ),
        ],
    )?;
    let mut eng0 = SimEngine::new();
    eng0.load_netlist(tick0_clk_high, LoadMode::ColdReset, &[]);
    assert_eq!(eng0.step_single_tick(), Tick(1));
    assert_eq!(eng0.node_state(NodeId(2)), Some(LogicLevel::High));
    assert_eq!(eng0.node_state(NodeId(3)), Some(LogicLevel::Low));

    // 2. ff_d: rising edge captures, falling/high/low hold
    let net_d = build_netlist(
        1,
        4,
        vec![
            switch_comp(1, 0, 0),
            switch_comp(2, 1, 0),
            comp(
                3,
                "ff_d",
                vec![pin(0), pin(1)],
                vec![pin(2), pin(3)],
                RawComponentParams::default(),
            ),
        ],
    )?;
    eng.load_netlist(net_d, LoadMode::ColdReset, &[]);
    eng.step_single_tick(); // Tick(1): Q=0, Q_bar=1
                            // Change d=1 with clk=0 -> Q remains 0
    eng.apply_input_poke(
        ComponentId(1),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::Low));
    // Rising edge clk: 0 -> 1 captures d=1
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(3)), Some(LogicLevel::Low));
    // Change d=0 while clk stays 1 (1->1) -> holds Q=1
    eng.apply_input_poke(
        ComponentId(1),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::High));
    // Falling edge clk: 1 -> 0 -> holds Q=1
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::High));
    // Rising edge clk: 0 -> 1 captures d=0
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::Low));
    assert_eq!(eng.node_state(NodeId(3)), Some(LogicLevel::High));

    // 3. ff_sr: (0,0) hold, (1,0) set, (0,1) reset, (1,1) hold preserving Q_bar = !Q
    let net_sr = build_netlist(
        1,
        5,
        vec![
            switch_comp(1, 0, 1), // s=1
            switch_comp(2, 1, 0), // clk=0
            switch_comp(3, 2, 1), // r=1
            comp(
                4,
                "ff_sr",
                vec![pin(0), pin(1), pin(2)],
                vec![pin(3), pin(4)],
                RawComponentParams::default(),
            ),
        ],
    )?;
    eng.load_netlist(net_sr, LoadMode::ColdReset, &[]);
    eng.step_single_tick(); // Q=0, Q_bar=1
                            // Rising edge with S=1, R=1 while Q=0 -> holds Q=0, Q_bar=1
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(3)), Some(LogicLevel::Low));
    assert_eq!(eng.node_state(NodeId(4)), Some(LogicLevel::High));
    // Falling edge, set S=1, R=0, rising edge -> Q=1, Q_bar=0
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.apply_input_poke(
        ComponentId(3),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.step_single_tick();
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(3)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(4)), Some(LogicLevel::Low));
    // Falling edge, S=1, R=1 while Q=1 -> holds Q=1, Q_bar=0
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.apply_input_poke(
        ComponentId(3),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(3)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(4)), Some(LogicLevel::Low));
    // Reset with S=0, R=1 -> Q=0, Q_bar=1
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.apply_input_poke(
        ComponentId(1),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.step_single_tick();
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(3)), Some(LogicLevel::Low));
    assert_eq!(eng.node_state(NodeId(4)), Some(LogicLevel::High));

    // 4. ff_jk: (1,1) toggles, (0,0) holds, (0,1) resets, (1,0) sets
    let net_jk = build_netlist(
        1,
        5,
        vec![
            switch_comp(1, 0, 1), // j=1
            switch_comp(2, 1, 0), // clk=0
            switch_comp(3, 2, 1), // k=1
            comp(
                4,
                "ff_jk",
                vec![pin(0), pin(1), pin(2)],
                vec![pin(3), pin(4)],
                RawComponentParams::default(),
            ),
        ],
    )?;
    eng.load_netlist(net_jk, LoadMode::ColdReset, &[]);
    eng.step_single_tick(); // Q=0, Q_bar=1
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick(); // toggle -> Q=1, Q_bar=0
    assert_eq!(eng.node_state(NodeId(3)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(4)), Some(LogicLevel::Low));
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.step_single_tick();
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick(); // toggle -> Q=0, Q_bar=1
    assert_eq!(eng.node_state(NodeId(3)), Some(LogicLevel::Low));
    assert_eq!(eng.node_state(NodeId(4)), Some(LogicLevel::High));

    // 5. ff_t: T=0 holds, T=1 toggles on each rising edge
    let net_t = build_netlist(
        1,
        4,
        vec![
            switch_comp(1, 0, 1),
            clock_comp(2, 1, 2),
            comp(
                3,
                "ff_t",
                vec![pin(0), pin(1)],
                vec![pin(2), pin(3)],
                RawComponentParams::default(),
            ),
        ],
    )?;
    eng.load_netlist(net_t, LoadMode::ColdReset, &[]);
    // Clock toggles at ticks 2 (0->1), 4 (1->0), 6 (0->1), 8 (1->0)
    // FF evaluates at tick 3 (Q=1) and tick 7 (Q=0)
    eng.advance_ticks(TickCount(3));
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::High));
    eng.advance_ticks(TickCount(4));
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::Low));

    // 6. 2-stage shift register (ff_d1 -> ff_d2) sharing same clock
    let shift_net = build_netlist(
        1,
        6,
        vec![
            switch_comp(1, 0, 1), // din = 1
            clock_comp(2, 1, 3),  // rising edges at tick 3, 9
            comp(
                3,
                "ff_d",
                vec![pin(0), pin(1)],
                vec![pin(2), pin(3)],
                RawComponentParams::default(),
            ),
            comp(
                4,
                "ff_d",
                vec![pin(2), pin(1)],
                vec![pin(4), pin(5)],
                RawComponentParams::default(),
            ),
        ],
    )?;
    eng.load_netlist(shift_net, LoadMode::ColdReset, &[]);
    eng.advance_ticks(TickCount(4)); // tick 3 clk 0->1 -> tick 4: q1=1, q2=0 (q2 saw old q1=0 at tick 3)
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(4)), Some(LogicLevel::Low));
    eng.advance_ticks(TickCount(6)); // tick 9 clk 0->1 -> tick 10: q2=1
    assert_eq!(eng.node_state(NodeId(4)), Some(LogicLevel::High));
    Ok(())
}

#[test]
fn clock_edge_guard_executes_falling_edge_before_o1_fast_forward() -> Result<(), String> {
    // Regression test for clear_idle_queue() curr_clk != prev_clk guard:
    // io_clock(half_period=100) drives ff_t(t=1) and seq_counter_8(rst=0) and ff_d(d=switch).
    let net = build_netlist(
        1,
        15,
        vec![
            switch_comp(1, 0, 1),  // t=1 / d=1
            switch_comp(2, 1, 0),  // rst=0
            clock_comp(3, 2, 100), // rising at 100, falling at 200, rising at 300, falling at 400
            comp(
                4,
                "ff_t",
                vec![pin(0), pin(2)],
                vec![pin(3), pin(4)],
                RawComponentParams::default(),
            ),
            comp(
                5,
                "seq_counter_8",
                vec![pin(2), pin(1)],
                pins(5, 8),
                RawComponentParams::default(),
            ),
            comp(
                6,
                "ff_d",
                vec![pin(0), pin(2)],
                vec![pin(13), pin(14)],
                RawComponentParams::default(),
            ),
        ],
    )?;
    let mut eng = SimEngine::new();
    eng.load_netlist(net, LoadMode::ColdReset, &[]);

    // Edge 1 (Tick 100): clk 0 -> 1
    assert_eq!(
        eng.step_clock_edge(TickCount(10)),
        (
            StepClockOutcome::ClockEdgeReached,
            TickCount(100),
            Tick(100)
        )
    );
    // Edge 2 (Tick 200): clk 1 -> 0 (consumes 1 active tick at 101 for rising edge capture, then jumps)
    assert_eq!(
        eng.step_clock_edge(TickCount(10)),
        (
            StepClockOutcome::ClockEdgeReached,
            TickCount(100),
            Tick(200)
        )
    );
    assert_eq!(eng.node_state(NodeId(3)), Some(LogicLevel::High));
    assert_eq!(read_byte_nodes(&eng, 5), 1);

    // Edge 3 (Tick 300): clk 0 -> 1 (consumes 1 active tick at 201 to record prev_clk=Low, then jumps!)
    assert_eq!(
        eng.step_clock_edge(TickCount(10)),
        (
            StepClockOutcome::ClockEdgeReached,
            TickCount(100),
            Tick(300)
        )
    );
    // Step 1 tick to observe the 2nd rising edge effect -> ff_t toggles Low, counter becomes 2!
    assert_eq!(eng.step_single_tick(), Tick(301));
    assert_eq!(eng.node_state(NodeId(3)), Some(LogicLevel::Low));
    assert_eq!(read_byte_nodes(&eng, 5), 2);

    // Also test advance_ticks across multiple clock periods (400->falling, 500->rising, 600->falling, 700->rising)
    assert_eq!(eng.advance_ticks(TickCount(401)), Tick(702));
    assert_eq!(eng.node_state(NodeId(3)), Some(LogicLevel::Low)); // toggled at 301(0), 501(1), 701(0)
    assert_eq!(read_byte_nodes(&eng, 5), 4);

    // Changing d while clk == 0 (at Tick 702, clk is High; advance 98 ticks to clk=Low at Tick 800, then settle at 801)
    eng.advance_ticks(TickCount(99)); // Tick 801: clk=Low, prev_clk=Low
    eng.apply_input_poke(
        ComponentId(1),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    // ff_d is in current_queue, but clk == prev_clk == Low and outputs don't change -> step_clock_edge(0) jumps in O(1)!
    assert_eq!(
        eng.step_clock_edge(TickCount(0)),
        (StepClockOutcome::ClockEdgeReached, TickCount(99), Tick(900))
    );
    assert_eq!(eng.step_single_tick(), Tick(901));
    assert_eq!(eng.node_state(NodeId(13)), Some(LogicLevel::Low));
    Ok(())
}

#[test]
fn comp_015_seq_latch_8_transparent_and_hold_including_undriven_en() -> Result<(), String> {
    let mut d_and_en = pins(0, 8);
    d_and_en.push(pin(8));
    let net = build_netlist(
        1,
        17,
        vec![
            input8_comp(1, 0, Some(0xA5)),
            switch_comp(2, 8, 1), // en = 1
            comp(
                3,
                "seq_latch_8",
                d_and_en.clone(),
                pins(9, 8),
                RawComponentParams::default(),
            ),
        ],
    )?;
    let mut eng = SimEngine::new();
    eng.load_netlist(net, LoadMode::ColdReset, &[]);
    assert_eq!(read_byte_nodes(&eng, 9), 0x00);

    // 1-tick delay transparent capture
    eng.step_single_tick();
    assert_eq!(read_byte_nodes(&eng, 9), 0xA5);

    // Transparent tracking while en == 1
    assert_eq!(
        eng.apply_input_poke(
            ComponentId(1),
            InputKind::ByteSet,
            InputPayload::Byte(ByteValue(0x3C))
        ),
        PokeOutcome::Applied
    );
    assert_eq!(read_byte_nodes(&eng, 9), 0xA5);
    eng.step_single_tick();
    assert_eq!(read_byte_nodes(&eng, 9), 0x3C);

    // Disable en = 0 -> holds 0x3C regardless of d0..d7 changes
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.step_single_tick();
    eng.apply_input_poke(
        ComponentId(1),
        InputKind::ByteSet,
        InputPayload::Byte(ByteValue(0xFF)),
    );
    eng.advance_ticks(TickCount(5));
    assert_eq!(read_byte_nodes(&eng, 9), 0x3C);

    // Reset clears latch back to 0x00
    eng.reset(&[]);
    assert_eq!(read_byte_nodes(&eng, 9), 0x00);

    // Undriven en defaults to 0 (holds 0x00 even with d0..d7 == 0xFF)
    let undriven_net = build_netlist(
        1,
        17,
        vec![
            input8_comp(1, 0, Some(0xFF)),
            comp(
                2,
                "seq_latch_8",
                d_and_en,
                pins(9, 8),
                RawComponentParams::default(),
            ),
        ],
    )?;
    eng.load_netlist(undriven_net, LoadMode::ColdReset, &[]);
    eng.advance_ticks(TickCount(3));
    assert_eq!(read_byte_nodes(&eng, 9), 0x00);
    Ok(())
}

#[test]
fn comp_016_seq_counter_8_wrap_async_rst_priority_and_release_safety() -> Result<(), String> {
    let net = build_netlist(
        1,
        10,
        vec![
            switch_comp(1, 0, 0), // clk
            switch_comp(2, 1, 0), // rst
            comp(
                3,
                "seq_counter_8",
                vec![pin(0), pin(1)],
                pins(2, 8),
                RawComponentParams::default(),
            ),
        ],
    )?;
    let mut eng = SimEngine::new();
    eng.load_netlist(net, LoadMode::ColdReset, &[]);
    assert_eq!(read_byte_nodes(&eng, 2), 0);

    // Count 0 -> 1 -> ... -> 255 -> 0
    for expected in 1..=256_u16 {
        eng.apply_input_poke(
            ComponentId(1),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::High),
        );
        eng.step_single_tick();
        assert_eq!(
            read_byte_nodes(&eng, 2),
            u8::try_from(expected & 0xFF).unwrap_or(0)
        );
        eng.apply_input_poke(
            ComponentId(1),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::Low),
        );
        eng.step_single_tick();
    }

    // Increment to 3, then async rst == 1 while clk == 0 clears to 0
    for _ in 0..3 {
        eng.apply_input_poke(
            ComponentId(1),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::High),
        );
        eng.step_single_tick();
        eng.apply_input_poke(
            ComponentId(1),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::Low),
        );
        eng.step_single_tick();
    }
    assert_eq!(read_byte_nodes(&eng, 2), 3);

    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(read_byte_nodes(&eng, 2), 0);

    // Simultaneous rst=1 and rising clk (0 -> 1): rst takes priority (stays 0) AND updates prev_clk=High
    eng.apply_input_poke(
        ComponentId(1),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(read_byte_nodes(&eng, 2), 0);

    // Release rst -> 0 while clk stays High: MUST NOT trigger a false increment!
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.step_single_tick();
    assert_eq!(read_byte_nodes(&eng, 2), 0);

    // Next genuine falling -> rising edge increments 0 -> 1
    eng.apply_input_poke(
        ComponentId(1),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.step_single_tick();
    eng.apply_input_poke(
        ComponentId(1),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(read_byte_nodes(&eng, 2), 1);
    Ok(())
}

#[test]
fn comp_017_arith_adder_8_addition_carry_and_undriven_cin() -> Result<(), String> {
    let mut adder_inputs = pins(0, 16);
    adder_inputs.push(pin(16));
    let net = build_netlist(
        1,
        26,
        vec![
            input8_comp(1, 0, Some(0xAA)),
            input8_comp(2, 8, Some(0x55)),
            switch_comp(3, 16, 0),
            comp(
                4,
                "arith_adder_8",
                adder_inputs,
                pins(17, 9),
                RawComponentParams::default(),
            ),
        ],
    )?;
    let mut eng = SimEngine::new();
    eng.load_netlist(net, LoadMode::ColdReset, &[]);
    assert_eq!(read_byte_nodes(&eng, 17), 0);
    assert_eq!(eng.node_state(NodeId(25)), Some(LogicLevel::Low));

    // 1-tick combinational delay: 0xAA + 0x55 + 0 = 0xFF, cout = 0
    eng.step_single_tick();
    assert_eq!(read_byte_nodes(&eng, 17), 0xFF);
    assert_eq!(eng.node_state(NodeId(25)), Some(LogicLevel::Low));

    // 255 + 1 + 0 = 0, cout = 1
    eng.apply_input_poke(
        ComponentId(1),
        InputKind::ByteSet,
        InputPayload::Byte(ByteValue(255)),
    );
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::ByteSet,
        InputPayload::Byte(ByteValue(1)),
    );
    eng.step_single_tick();
    assert_eq!(read_byte_nodes(&eng, 17), 0);
    assert_eq!(eng.node_state(NodeId(25)), Some(LogicLevel::High));

    // 255 + 255 + 1 = 255, cout = 1
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::ByteSet,
        InputPayload::Byte(ByteValue(255)),
    );
    eng.apply_input_poke(
        ComponentId(3),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(read_byte_nodes(&eng, 17), 255);
    assert_eq!(eng.node_state(NodeId(25)), Some(LogicLevel::High));

    // Shared input node across all 17 adder pins (push_unique_fanout deduplication + undriven cin)
    let shared_net = build_netlist(
        1,
        11,
        vec![
            switch_comp(1, 0, 1),
            comp(
                2,
                "arith_adder_8",
                vec![pin(0); 17],
                pins(1, 9),
                RawComponentParams::default(),
            ),
        ],
    )?;
    eng.load_netlist(shared_net, LoadMode::ColdReset, &[]);
    eng.step_single_tick();
    // 255 + 255 + 1 = 255, cout = 1
    assert_eq!(read_byte_nodes(&eng, 1), 255);
    assert_eq!(eng.node_state(NodeId(9)), Some(LogicLevel::High));
    eng.apply_input_poke(
        ComponentId(1),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.step_single_tick();
    assert_eq!(read_byte_nodes(&eng, 1), 0);
    assert_eq!(eng.node_state(NodeId(9)), Some(LogicLevel::Low));
    Ok(())
}

#[test]
fn comp_018_to_021_input8_pokes_preserve_state_and_observational_sinks() -> Result<(), String> {
    let mut d_and_en = pins(8, 8);
    d_and_en.push(pin(1));
    let mut adder_in = pins(8, 8);
    adder_in.extend(pins(16, 8));
    adder_in.push(pin(1));

    let net1 = build_netlist(
        1,
        52,
        vec![
            switch_comp(1, 0, 0),          // clk=0
            switch_comp(2, 1, 1),          // en=1 / cin=1
            switch_comp(3, 2, 0),          // rst=0
            switch_comp(4, 3, 1),          // d=1
            input8_comp(5, 8, Some(0x12)), // io_input_8 = 0x12
            comp(
                6,
                "ff_d",
                vec![pin(3), pin(0)],
                vec![pin(4), pin(5)],
                RawComponentParams::default(),
            ),
            comp(
                7,
                "seq_latch_8",
                d_and_en.clone(),
                pins(16, 8),
                RawComponentParams::default(),
            ),
            comp(
                8,
                "seq_counter_8",
                vec![pin(0), pin(2)],
                pins(24, 8),
                RawComponentParams::default(),
            ),
            comp(
                9,
                "arith_adder_8",
                adder_in.clone(),
                pins(32, 9),
                RawComponentParams::default(),
            ),
            comp(
                10,
                "io_7seg",
                pins(24, 8),
                vec![],
                RawComponentParams::default(),
            ),
            comp(
                11,
                "io_color_led",
                pins(32, 8),
                vec![],
                RawComponentParams::default(),
            ),
            comp(
                12,
                "io_scope_8",
                pins(16, 8),
                vec![],
                RawComponentParams::default(),
            ),
        ],
    )?;

    let mut eng = SimEngine::new();
    eng.load_netlist(net1.clone(), LoadMode::ColdReset, &[]);
    assert_eq!(read_byte_nodes(&eng, 8), 0x12);

    // Mismatched pokes ignored
    assert_eq!(
        eng.apply_input_poke(
            ComponentId(5),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::High)
        ),
        PokeOutcome::Ignored
    );
    assert_eq!(
        eng.apply_input_poke(
            ComponentId(10),
            InputKind::ByteSet,
            InputPayload::Byte(ByteValue(1))
        ),
        PokeOutcome::Ignored
    );
    assert_eq!(
        eng.apply_input_poke(
            ComponentId(1),
            InputKind::ByteSet,
            InputPayload::Byte(ByteValue(1))
        ),
        PokeOutcome::Ignored
    );

    // Clock rising edge + latch + adder settle
    eng.apply_input_poke(
        ComponentId(1),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick(); // Tick 1: ff_d Q=1, latch=0x12, counter=1, adder=0x12 + 0 + 1 = 0x13
    assert_eq!(eng.node_state(NodeId(4)), Some(LogicLevel::High));
    assert_eq!(read_byte_nodes(&eng, 16), 0x12);
    assert_eq!(read_byte_nodes(&eng, 24), 1);
    assert_eq!(read_byte_nodes(&eng, 32), 0x13);

    // Poke io_input_8 to 0x20 while paused -> 0-delay update at Tick(1)
    assert_eq!(
        eng.apply_input_poke(
            ComponentId(5),
            InputKind::ByteSet,
            InputPayload::Byte(ByteValue(0x20))
        ),
        PokeOutcome::Applied
    );
    assert_eq!(eng.current_tick(), Tick(1));
    assert_eq!(read_byte_nodes(&eng, 8), 0x20);

    // Disable latch en=0, keep clk=1, advance 1 tick so latch captures 0x20? Wait: en=0 at Tick 1 means at Tick 2 latch holds 0x12!
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.step_single_tick(); // Tick 2: latch holds 0x12, adder = 0x20 + 0x12 + 0 = 0x32
    assert_eq!(read_byte_nodes(&eng, 16), 0x12);
    assert_eq!(read_byte_nodes(&eng, 32), 0x32);

    // PreserveState reload with SAME io_input_8 params.value (0x12): preserves poked 0x20, ff_d (1, prev_clk=1), latch (0x12), counter (1, prev_clk=1), adder (0x32)
    eng.load_netlist(net1, LoadMode::PreserveState, &[]);
    assert_eq!(read_byte_nodes(&eng, 8), 0x20);
    assert_eq!(eng.node_state(NodeId(4)), Some(LogicLevel::High));
    assert_eq!(read_byte_nodes(&eng, 16), 0x12);
    assert_eq!(read_byte_nodes(&eng, 24), 1);
    assert_eq!(read_byte_nodes(&eng, 32), 0x32);

    // PreserveState reload with CHANGED io_input_8 params.value (0x12 -> 0x44): updates live output immediately!
    let net2 = build_netlist(
        2,
        52,
        vec![
            switch_comp(1, 0, 1),
            switch_comp(2, 1, 0),
            switch_comp(3, 2, 0),
            switch_comp(4, 3, 1),
            input8_comp(5, 8, Some(0x44)),
            comp(
                6,
                "ff_d",
                vec![pin(3), pin(0)],
                vec![pin(4), pin(5)],
                RawComponentParams::default(),
            ),
            comp(
                7,
                "seq_latch_8",
                d_and_en,
                pins(16, 8),
                RawComponentParams::default(),
            ),
            comp(
                8,
                "seq_counter_8",
                vec![pin(0), pin(2)],
                pins(24, 8),
                RawComponentParams::default(),
            ),
            comp(
                9,
                "arith_adder_8",
                adder_in,
                pins(32, 9),
                RawComponentParams::default(),
            ),
            comp(
                10,
                "io_7seg",
                pins(24, 8),
                vec![],
                RawComponentParams::default(),
            ),
            comp(
                11,
                "io_color_led",
                pins(32, 8),
                vec![],
                RawComponentParams::default(),
            ),
            comp(
                12,
                "io_scope_8",
                pins(16, 8),
                vec![],
                RawComponentParams::default(),
            ),
        ],
    )?;
    eng.load_netlist(net2, LoadMode::PreserveState, &[]);
    assert_eq!(read_byte_nodes(&eng, 8), 0x44);
    assert_eq!(read_byte_nodes(&eng, 16), 0x12);
    assert_eq!(read_byte_nodes(&eng, 24), 1);
    eng.step_single_tick(); // adder updates to 0x44 + 0x12 + 0 = 0x56; ff_d and counter do NOT spuriously trigger on clk=1
    assert_eq!(read_byte_nodes(&eng, 32), 0x56);
    assert_eq!(read_byte_nodes(&eng, 24), 1);

    // Type swap at ComponentId(8) (seq_counter_8 -> seq_latch_8) resets state cleanly
    let mut swap_in = pins(8, 8);
    swap_in.push(pin(2));
    let net3 = build_netlist(
        3,
        32,
        vec![
            switch_comp(2, 1, 0),
            switch_comp(3, 2, 0),
            input8_comp(5, 8, Some(0x44)),
            comp(
                8,
                "seq_latch_8",
                swap_in,
                pins(24, 8),
                RawComponentParams::default(),
            ),
        ],
    )?;
    eng.load_netlist(net3, LoadMode::PreserveState, &[]);
    assert_eq!(read_byte_nodes(&eng, 24), 0x00);
    Ok(())
}

#[test]
fn t5_rs_01_cross_type_preserve_state_id_swaps_and_idle_clock_edge() -> Result<(), String> {
    // Load initial netlist with:
    // id 1: io_input_8 (value=0xAA -> out 0..7)
    // id 2: io_switch (default=1 -> out 8)
    // id 3: io_switch (clk=0 -> out 9)
    // id 4: ff_sr (s=8, clk=9, r=10 -> q=11, q_bar=12)
    // id 5: seq_latch_8 (d=0..7, en=8 -> q=13..20)
    // id 6: seq_counter_8 (clk=9, rst=10 -> q=21..28)
    // id 7: arith_adder_8 (a=0..7, b=13..20, cin=8 -> sum=29..36, cout=37)
    let mut latch_in = pins(0, 8);
    latch_in.push(pin(8));
    let mut adder_in = pins(0, 8);
    adder_in.extend(pins(13, 8));
    adder_in.push(pin(8));

    let net1 = build_netlist(
        1,
        38,
        vec![
            input8_comp(1, 0, Some(0xAA)),
            switch_comp(2, 8, 1),
            switch_comp(3, 9, 0),
            switch_comp(8, 10, 0),
            comp(
                4,
                "ff_sr",
                vec![pin(8), pin(9), pin(10)],
                vec![pin(11), pin(12)],
                RawComponentParams::default(),
            ),
            comp(
                5,
                "seq_latch_8",
                latch_in,
                pins(13, 8),
                RawComponentParams::default(),
            ),
            comp(
                6,
                "seq_counter_8",
                vec![pin(9), pin(10)],
                pins(21, 8),
                RawComponentParams::default(),
            ),
            comp(
                7,
                "arith_adder_8",
                adder_in,
                pins(29, 9),
                RawComponentParams::default(),
            ),
        ],
    )?;

    let mut eng = SimEngine::new();
    eng.load_netlist(net1, LoadMode::ColdReset, &[]);
    eng.apply_input_poke(
        ComponentId(3),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick(); // Tick(1): ff_sr q=1, latch=0xAA, counter=1
    eng.step_single_tick(); // Tick(2): adder settles 0xAA + 0xAA + 1 = 0x55, cout=1
    assert_eq!(eng.node_state(NodeId(11)), Some(LogicLevel::High));
    assert_eq!(read_byte_nodes(&eng, 13), 0xAA);
    assert_eq!(read_byte_nodes(&eng, 21), 1);
    assert_eq!(read_byte_nodes(&eng, 29), 0x55);
    assert_eq!(eng.node_state(NodeId(37)), Some(LogicLevel::High));

    // Return clk to Low before PreserveState type-swap reload so freshly reset seq_counter_8 does not see clk=High
    eng.apply_input_poke(
        ComponentId(3),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.step_single_tick(); // Tick(3)

    // Hot-reload (PreserveState) swapping types across all M4 families:
    // id 1: io_input_8 -> io_switch (default=0, out 0)
    // id 2: io_switch -> io_input_8 (value=0x00, out 1..8)
    // id 4: ff_sr -> ff_jk (j=0, clk=9, k=10 -> q=11, q_bar=12)
    // id 5: seq_latch_8 -> seq_counter_8 (clk=9, rst=10 -> q=13..20)
    // id 6: seq_counter_8 -> seq_latch_8 (d=1..8, en=0 -> q=21..28)
    // id 7: arith_adder_8 -> seq_latch_8 (d=1..8, en=0 -> q=29..36)
    let mut latch6_in = pins(1, 8);
    latch6_in.push(pin(0));
    let mut latch7_in = pins(1, 8);
    latch7_in.push(pin(0));
    let net2 = build_netlist(
        2,
        38,
        vec![
            switch_comp(1, 0, 0),
            input8_comp(2, 1, Some(0)),
            switch_comp(3, 9, 0),
            switch_comp(8, 10, 0),
            comp(
                4,
                "ff_jk",
                vec![pin(0), pin(9), pin(10)],
                vec![pin(11), pin(12)],
                RawComponentParams::default(),
            ),
            comp(
                5,
                "seq_counter_8",
                vec![pin(9), pin(10)],
                pins(13, 8),
                RawComponentParams::default(),
            ),
            comp(
                6,
                "seq_latch_8",
                latch6_in,
                pins(21, 8),
                RawComponentParams::default(),
            ),
            comp(
                7,
                "seq_latch_8",
                latch7_in,
                pins(29, 8),
                RawComponentParams::default(),
            ),
        ],
    )?;

    eng.load_netlist(net2, LoadMode::PreserveState, &[]);
    assert_eq!(eng.current_tick(), Tick(3));
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::Low));
    assert_eq!(read_byte_nodes(&eng, 1), 0);
    assert_eq!(eng.node_state(NodeId(11)), Some(LogicLevel::Low));
    assert_eq!(eng.node_state(NodeId(12)), Some(LogicLevel::Low));
    assert_eq!(read_byte_nodes(&eng, 13), 0);
    assert_eq!(read_byte_nodes(&eng, 21), 0);
    assert_eq!(read_byte_nodes(&eng, 29), 0);

    // Tick(3) settles ff_jk q_bar=1 while seq_counter_8 (id 5) and seq_latch_8 (id 6, 7) remain 0
    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(11)), Some(LogicLevel::Low));
    assert_eq!(eng.node_state(NodeId(12)), Some(LogicLevel::High));
    assert_eq!(read_byte_nodes(&eng, 13), 0);
    assert_eq!(read_byte_nodes(&eng, 21), 0);
    assert_eq!(read_byte_nodes(&eng, 29), 0);
    Ok(())
}

#[test]
fn mid_run_clock_creation_syncs_across_all_phase_regions_and_harmonics() -> Result<(), String> {
    // Reference clock id=1 (H=10) running from Tick(0) on node 0.
    let mut eng = SimEngine::new();
    let net0 = build_netlist(1, 5, vec![clock_comp(1, 0, 10)])?;
    eng.load_netlist(net0, LoadMode::ColdReset, &[]);
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::Low));

    // T = 4 (< H=10): insert clk_a id=2 (H=10, node 1) -> Low, remaining = 6.
    assert_eq!(eng.advance_ticks(TickCount(4)), Tick(4));
    let net1 = build_netlist(2, 5, vec![clock_comp(1, 0, 10), clock_comp(2, 1, 10)])?;
    eng.load_netlist(net1, LoadMode::PreserveState, &[]);
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::Low));
    assert_eq!(eng.node_state(NodeId(1)), Some(LogicLevel::Low));

    // T = 10 (== H=10): both ref and clk_a toggle High; insert clk_b id=3 (H=10, node 2) -> High, rem = 10.
    assert_eq!(eng.advance_ticks(TickCount(6)), Tick(10));
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(1)), Some(LogicLevel::High));
    let net2 = build_netlist(
        3,
        5,
        vec![
            clock_comp(1, 0, 10),
            clock_comp(2, 1, 10),
            clock_comp(3, 2, 10),
        ],
    )?;
    eng.load_netlist(net2, LoadMode::PreserveState, &[]);
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::High));

    // T = 15 (H < T < 2H): insert clk_c id=4 (H=10, node 3) -> High, rem = 5.
    assert_eq!(eng.advance_ticks(TickCount(5)), Tick(15));
    let net3 = build_netlist(
        4,
        5,
        vec![
            clock_comp(1, 0, 10),
            clock_comp(2, 1, 10),
            clock_comp(3, 2, 10),
            clock_comp(4, 3, 10),
        ],
    )?;
    eng.load_netlist(net3, LoadMode::PreserveState, &[]);
    assert_eq!(eng.node_state(NodeId(3)), Some(LogicLevel::High));

    // T = 20: all four clocks fall High -> Low simultaneously!
    assert_eq!(eng.advance_ticks(TickCount(5)), Tick(20));
    for n in 0..4 {
        assert_eq!(eng.node_state(NodeId(n)), Some(LogicLevel::Low));
    }

    // T = 23 (T > 2H): insert clk_d id=5 (H=10, node 4) -> Low, rem = 7.
    assert_eq!(eng.advance_ticks(TickCount(3)), Tick(23));
    let net4 = build_netlist(
        5,
        5,
        vec![
            clock_comp(1, 0, 10),
            clock_comp(2, 1, 10),
            clock_comp(3, 2, 10),
            clock_comp(4, 3, 10),
            clock_comp(5, 4, 10),
        ],
    )?;
    eng.load_netlist(net4, LoadMode::PreserveState, &[]);
    assert_eq!(eng.node_state(NodeId(4)), Some(LogicLevel::Low));

    // T = 30: all five clocks rise Low -> High simultaneously, then T = 40 fall High -> Low.
    assert_eq!(eng.advance_ticks(TickCount(7)), Tick(30));
    for n in 0..5 {
        assert_eq!(eng.node_state(NodeId(n)), Some(LogicLevel::High));
    }
    assert_eq!(eng.advance_ticks(TickCount(10)), Tick(40));
    for n in 0..5 {
        assert_eq!(eng.node_state(NodeId(n)), Some(LogicLevel::Low));
    }

    // Test H=1 at even (T=6 -> Low) and odd (T=7 -> High), plus harmonic clocks (H=5 & H=10) at T=13.
    let mut h1_eng = SimEngine::new();
    h1_eng.load_netlist(build_netlist(1, 2, vec![])?, LoadMode::ColdReset, &[]);
    assert_eq!(h1_eng.advance_ticks(TickCount(6)), Tick(6));
    h1_eng.load_netlist(
        build_netlist(2, 2, vec![clock_comp(10, 0, 1)])?,
        LoadMode::PreserveState,
        &[],
    );
    assert_eq!(h1_eng.node_state(NodeId(0)), Some(LogicLevel::Low));
    assert_eq!(h1_eng.step_single_tick(), Tick(7));
    assert_eq!(h1_eng.node_state(NodeId(0)), Some(LogicLevel::High));

    h1_eng.load_netlist(
        build_netlist(3, 2, vec![clock_comp(10, 0, 1), clock_comp(11, 1, 1)])?,
        LoadMode::PreserveState,
        &[],
    );
    assert_eq!(h1_eng.node_state(NodeId(1)), Some(LogicLevel::High));
    assert_eq!(h1_eng.step_single_tick(), Tick(8));
    assert_eq!(h1_eng.node_state(NodeId(0)), Some(LogicLevel::Low));
    assert_eq!(h1_eng.node_state(NodeId(1)), Some(LogicLevel::Low));

    // Harmonic clocks H=5 & H=10 inserted at T=13 match a ColdReset engine advanced 13 ticks.
    let harmonic_net = build_netlist(1, 2, vec![clock_comp(20, 0, 5), clock_comp(21, 1, 10)])?;
    let mut live_harm = SimEngine::new();
    live_harm.load_netlist(build_netlist(1, 2, vec![])?, LoadMode::ColdReset, &[]);
    assert_eq!(live_harm.advance_ticks(TickCount(13)), Tick(13));
    live_harm.load_netlist(harmonic_net.clone(), LoadMode::PreserveState, &[]);

    let mut cold_harm = SimEngine::new();
    cold_harm.load_netlist(harmonic_net, LoadMode::ColdReset, &[]);
    assert_eq!(cold_harm.advance_ticks(TickCount(13)), Tick(13));

    for _ in 0..30 {
        assert_eq!(
            live_harm.node_state(NodeId(0)),
            cold_harm.node_state(NodeId(0))
        );
        assert_eq!(
            live_harm.node_state(NodeId(1)),
            cold_harm.node_state(NodeId(1))
        );
        live_harm.step_single_tick();
        cold_harm.step_single_tick();
    }
    Ok(())
}

#[test]
fn mid_run_high_clock_propagates_to_downstream_gates_sequential_and_observers() -> Result<(), String>
{
    // Node map:
    // 0: existing switch (1), 1: existing gate_not(clk -> out, initially undriven->High),
    // 2: new io_clock(H=10) out, 3: gate_not(clk), 4: gate_and(clk, sw), 5: gate_or(clk, low=6),
    // 6: undriven low, 7: ff_d.q, 8: ff_d.q_bar, 9..=16: seq_counter_8 q0..q7
    let pre_net = build_netlist(
        1,
        17,
        vec![
            switch_comp(1, 0, 1),
            gate1_comp(2, "gate_not", 2, 1), // node 2 initially undriven Low -> node 1 settles High at Tick(1)
        ],
    )?;
    let mut eng = SimEngine::new();
    eng.load_netlist(pre_net, LoadMode::ColdReset, &[]);
    assert_eq!(eng.advance_ticks(TickCount(15)), Tick(15));
    assert_eq!(eng.node_state(NodeId(1)), Some(LogicLevel::High));

    // At T=15, H=10 -> (15/10)%2 == 1 -> High, remaining = 5 (next edge at T=20).
    // Connect new io_clock (id=3) to existing gate_not (id=2), io_led (id=4), new gate_not (id=5),
    // gate_and (id=6), gate_or (id=7), ff_d (id=8), and seq_counter_8 (id=9).
    let live_net = build_netlist(
        2,
        17,
        vec![
            switch_comp(1, 0, 1),
            gate1_comp(2, "gate_not", 2, 1),
            clock_comp(3, 2, 10),
            led_comp(4, 2),
            gate1_comp(5, "gate_not", 2, 3),
            gate2_comp(6, "gate_and", 2, 0, 4),
            gate2_comp(7, "gate_or", 2, 6, 5),
            comp(
                8,
                "ff_d",
                vec![pin(0), pin(2)],
                vec![pin(7), pin(8)],
                RawComponentParams::default(),
            ),
            comp(
                9,
                "seq_counter_8",
                vec![pin(2), pin(6)],
                pins(9, 8),
                RawComponentParams::default(),
            ),
        ],
    )?;
    eng.load_netlist(live_net, LoadMode::PreserveState, &[]);

    // Immediately at T=15: io_clock output node 2 (also feeding io_led) is High.
    assert_eq!(eng.current_tick(), Tick(15));
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::High));

    // step_clock_edge with budget=100 must execute the pending T=16 evaluation first before
    // fast-forwarding to the next clock edge at T=20 (5 ticks total).
    assert_eq!(
        eng.step_clock_edge(TickCount(100)),
        (StepClockOutcome::ClockEdgeReached, TickCount(5), Tick(20))
    );
    // At T=20, clock just toggled High -> Low, while downstream gates/FF/counter hold the High-clock
    // values evaluated during T=16..19. Verify intermediate T=16 directly on a fresh clone too.
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::Low));
    assert_eq!(eng.node_state(NodeId(1)), Some(LogicLevel::Low)); // existing gate_not saw clk=High
    assert_eq!(eng.node_state(NodeId(3)), Some(LogicLevel::Low)); // new gate_not saw clk=High
    assert_eq!(eng.node_state(NodeId(4)), Some(LogicLevel::High)); // gate_and saw clk=High & sw=High
    assert_eq!(eng.node_state(NodeId(5)), Some(LogicLevel::High)); // gate_or saw clk=High
    assert_eq!(eng.node_state(NodeId(7)), Some(LogicLevel::High)); // ff_d captured D=1
    assert_eq!(eng.node_state(NodeId(8)), Some(LogicLevel::Low));
    assert_eq!(read_byte_nodes(&eng, 9), 1); // seq_counter_8 incremented on rising edge

    // Also verify single-tick propagation immediately at T=16 from a fresh T=15 insertion.
    let mut eng_tick = SimEngine::new();
    eng_tick.load_netlist(
        build_netlist(
            1,
            17,
            vec![switch_comp(1, 0, 1), gate1_comp(2, "gate_not", 2, 1)],
        )?,
        LoadMode::ColdReset,
        &[],
    );
    assert_eq!(eng_tick.advance_ticks(TickCount(15)), Tick(15));
    eng_tick.load_netlist(
        build_netlist(
            2,
            17,
            vec![
                switch_comp(1, 0, 1),
                gate1_comp(2, "gate_not", 2, 1),
                clock_comp(3, 2, 10),
                led_comp(4, 2),
                gate1_comp(5, "gate_not", 2, 3),
                gate2_comp(6, "gate_and", 2, 0, 4),
                gate2_comp(7, "gate_or", 2, 6, 5),
                comp(
                    8,
                    "ff_d",
                    vec![pin(0), pin(2)],
                    vec![pin(7), pin(8)],
                    RawComponentParams::default(),
                ),
                comp(
                    9,
                    "seq_counter_8",
                    vec![pin(2), pin(6)],
                    pins(9, 8),
                    RawComponentParams::default(),
                ),
            ],
        )?,
        LoadMode::PreserveState,
        &[],
    );
    assert_eq!(eng_tick.step_single_tick(), Tick(16));
    assert_eq!(eng_tick.node_state(NodeId(2)), Some(LogicLevel::High));
    assert_eq!(eng_tick.node_state(NodeId(1)), Some(LogicLevel::Low));
    assert_eq!(eng_tick.node_state(NodeId(3)), Some(LogicLevel::Low));
    assert_eq!(eng_tick.node_state(NodeId(4)), Some(LogicLevel::High));
    assert_eq!(eng_tick.node_state(NodeId(5)), Some(LogicLevel::High));
    assert_eq!(eng_tick.node_state(NodeId(7)), Some(LogicLevel::High));
    assert_eq!(read_byte_nodes(&eng_tick, 9), 1);
    Ok(())
}

#[test]
fn mid_run_clock_type_swap_undo_restore_duplicate_period_edit_and_reset_equivalence(
) -> Result<(), String> {
    let mut eng = SimEngine::new();
    // Start with switch id=1 (node 0) and clock id=2 (H=10, node 1).
    let net_start = build_netlist(1, 4, vec![switch_comp(1, 0, 1), clock_comp(2, 1, 10)])?;
    eng.load_netlist(net_start, LoadMode::ColdReset, &[]);

    // Delete clock id=2 at T=13 (when it is High).
    assert_eq!(eng.advance_ticks(TickCount(13)), Tick(13));
    assert_eq!(eng.node_state(NodeId(1)), Some(LogicLevel::High));
    let net_deleted = build_netlist(2, 4, vec![switch_comp(1, 0, 1)])?;
    eng.load_netlist(net_deleted, LoadMode::PreserveState, &[]);

    // Advance to T=15, then:
    // - type-swap id=1 from io_switch -> io_clock(H=10) on node 0 -> High, rem=5
    // - undo-restore same ComponentId(2) io_clock(H=10) on node 1 -> High, rem=5
    // - duplicate/paste new ComponentId(3) io_clock(H=10) on node 2 -> High, rem=5
    assert_eq!(eng.advance_ticks(TickCount(2)), Tick(15));
    let net_restored = build_netlist(
        3,
        4,
        vec![
            clock_comp(1, 0, 10),
            clock_comp(2, 1, 10),
            clock_comp(3, 2, 10),
        ],
    )?;
    eng.load_netlist(net_restored, LoadMode::PreserveState, &[]);
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(1)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::High));

    // All three clocks fall High -> Low together at T=20 (rem=5).
    assert_eq!(
        eng.step_clock_edge(TickCount(10)),
        (StepClockOutcome::ClockEdgeReached, TickCount(5), Tick(20))
    );
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::Low));
    assert_eq!(eng.node_state(NodeId(1)), Some(LogicLevel::Low));
    assert_eq!(eng.node_state(NodeId(2)), Some(LogicLevel::Low));

    // Surviving clock half_period edit clamping vs newly created clock global sync:
    // Reset to T=0 with surviving id=1 (H=20), advance to T=5 (Low, rem=15).
    let net_surv = build_netlist(4, 2, vec![clock_comp(1, 0, 20)])?;
    eng.load_netlist(net_surv, LoadMode::ColdReset, &[]);
    assert_eq!(eng.advance_ticks(TickCount(5)), Tick(5));
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::Low));

    // At T=5, shorten surviving id=1 from H=20 -> H=8 (keeps Low, clamps rem=15 -> 8 -> edge at T=13)
    // AND create new id=4 with H=8 (syncs to T=5 -> Low, rem = 8 - (5 % 8) = 3 -> edge at T=8).
    let net_mixed = build_netlist(5, 2, vec![clock_comp(1, 0, 8), clock_comp(4, 1, 8)])?;
    eng.load_netlist(net_mixed, LoadMode::PreserveState, &[]);
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::Low));
    assert_eq!(eng.node_state(NodeId(1)), Some(LogicLevel::Low));

    assert_eq!(eng.advance_ticks(TickCount(3)), Tick(8));
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::Low)); // surviving id=1 hasn't toggled yet
    assert_eq!(eng.node_state(NodeId(1)), Some(LogicLevel::High)); // new id=4 toggled at T=8

    assert_eq!(eng.advance_ticks(TickCount(5)), Tick(13));
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::High)); // surviving id=1 toggled at T=5+8=13

    // reset() restores Tick(0) and aligns both clocks identically to ColdReset.
    eng.reset(&[]);
    assert_eq!(eng.current_tick(), Tick(0));
    assert_eq!(eng.node_state(NodeId(0)), Some(LogicLevel::Low));
    assert_eq!(eng.node_state(NodeId(1)), Some(LogicLevel::Low));

    let mut cold_ref = SimEngine::new();
    cold_ref.load_netlist(
        build_netlist(5, 2, vec![clock_comp(1, 0, 8), clock_comp(4, 1, 8)])?,
        LoadMode::ColdReset,
        &[],
    );
    for _ in 0..24 {
        assert_eq!(eng.node_state(NodeId(0)), cold_ref.node_state(NodeId(0)));
        assert_eq!(eng.node_state(NodeId(1)), cold_ref.node_state(NodeId(1)));
        eng.step_single_tick();
        cold_ref.step_single_tick();
    }
    Ok(())
}

fn read_byte_from_engine(engine: &SimEngine, start: u32) -> u8 {
    let mut acc = 0_u8;
    for i in 0..8_u32 {
        if engine.node_state(NodeId(start + i)) == Some(LogicLevel::High) {
            acc |= 1_u8 << i;
        }
    }
    acc
}

fn read_nibble_from_engine(engine: &SimEngine, start: u32) -> u8 {
    let mut acc = 0_u8;
    for i in 0..4_u32 {
        if engine.node_state(NodeId(start + i)) == Some(LogicLevel::High) {
            acc |= 1_u8 << i;
        }
    }
    acc
}

fn input8_val_comp(id: u64, start_node: u32, value: u8) -> RawComponent {
    comp(
        id,
        "io_input_8",
        vec![],
        (start_node..start_node + 8).map(pin).collect(),
        RawComponentParams {
            value: Some(u64::from(value)),
            ..RawComponentParams::default()
        },
    )
}

#[test]
fn comp_022_seq_roll_latch_8_load_circular_thru_carry_async_rst_and_preserve() -> Result<(), String>
{
    let pins = |start: u32, count: u32| -> Vec<RawPinBinding> {
        (start..start + count).map(pin).collect()
    };
    // d=0..7, load=8, dir=9, cin=10, thru_c=11, clk=12, rst=13 -> q=14..21, cout=22
    let mut rl_in = pins(0, 8);
    rl_in.extend([pin(8), pin(9), pin(10), pin(11), pin(12), pin(13)]);
    let rl_out = pins(14, 9);

    let net = build_netlist(
        1,
        23,
        vec![
            input8_val_comp(1, 0, 0x81),
            switch_comp(2, 8, 1),  // load=1
            switch_comp(3, 9, 0),  // dir=0 (Left)
            switch_comp(4, 10, 0), // cin=0
            switch_comp(5, 11, 0), // thru_c=0 (circular)
            switch_comp(6, 12, 0), // clk=0
            switch_comp(7, 13, 0), // rst=0
            comp(
                8,
                "seq_roll_latch_8",
                rl_in,
                rl_out,
                RawComponentParams::default(),
            ),
        ],
    )?;

    let mut eng = SimEngine::new();
    eng.load_netlist(net.clone(), LoadMode::ColdReset, &[]);
    assert_eq!(read_byte_from_engine(&eng, 14), 0x00);
    assert_eq!(eng.node_state(NodeId(22)), Some(LogicLevel::Low));

    // Rising clk with load=1 -> loads 0x81, cout=0 after 1 tick
    eng.apply_input_poke(
        ComponentId(6),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    assert_eq!(read_byte_from_engine(&eng, 14), 0x00); // 1-tick delay
    eng.step_single_tick();
    assert_eq!(read_byte_from_engine(&eng, 14), 0x81);
    assert_eq!(eng.node_state(NodeId(22)), Some(LogicLevel::Low));

    // Falling clk, load=0 -> circular roll left: 0x81 -> 0x03, cout=1
    eng.apply_input_poke(
        ComponentId(6),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.step_single_tick();
    eng.apply_input_poke(
        ComponentId(6),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(read_byte_from_engine(&eng, 14), 0x03);
    assert_eq!(eng.node_state(NodeId(22)), Some(LogicLevel::High));

    // Next roll left: 0x03 -> 0x06, cout=0
    eng.apply_input_poke(
        ComponentId(6),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.step_single_tick();
    eng.apply_input_poke(
        ComponentId(6),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(read_byte_from_engine(&eng, 14), 0x06);
    assert_eq!(eng.node_state(NodeId(22)), Some(LogicLevel::Low));

    // Circular roll right (dir=1): 0x06 -> 0x03, cout=0 -> 0x81, cout=1
    eng.apply_input_poke(
        ComponentId(3),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.apply_input_poke(
        ComponentId(6),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.step_single_tick();
    eng.apply_input_poke(
        ComponentId(6),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(read_byte_from_engine(&eng, 14), 0x03);
    assert_eq!(eng.node_state(NodeId(22)), Some(LogicLevel::Low));

    eng.apply_input_poke(
        ComponentId(6),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.step_single_tick();
    eng.apply_input_poke(
        ComponentId(6),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(read_byte_from_engine(&eng, 14), 0x81);
    assert_eq!(eng.node_state(NodeId(22)), Some(LogicLevel::High));

    // 9-bit roll through carry (thru_c=1, dir=1, cin=0): 0x81 -> 0x40, cout=1
    eng.apply_input_poke(
        ComponentId(5),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.apply_input_poke(
        ComponentId(6),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.step_single_tick();
    eng.apply_input_poke(
        ComponentId(6),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(read_byte_from_engine(&eng, 14), 0x40);
    assert_eq!(eng.node_state(NodeId(22)), Some(LogicLevel::High));

    // PreserveState keeps (0x40, cout=1, prev_clk=1)
    eng.load_netlist(net, LoadMode::PreserveState, &[]);
    assert_eq!(read_byte_from_engine(&eng, 14), 0x40);
    assert_eq!(eng.node_state(NodeId(22)), Some(LogicLevel::High));

    // 9-bit roll left (dir=0, thru_c=1, cin=1): 0x40 -> 0x81, cout=0
    eng.apply_input_poke(
        ComponentId(3),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.apply_input_poke(
        ComponentId(4),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.apply_input_poke(
        ComponentId(6),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.step_single_tick();
    eng.apply_input_poke(
        ComponentId(6),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(read_byte_from_engine(&eng, 14), 0x81);
    assert_eq!(eng.node_state(NodeId(22)), Some(LogicLevel::Low));

    // Async rst=1 while clk=0 -> clears to 0x00, cout=0; then set clk=1 while rst=1,
    // then release rst=0 while clk=1 -> MUST NOT synthesize a false rising edge!
    eng.apply_input_poke(
        ComponentId(6),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.step_single_tick();
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    ); // load=1
    eng.apply_input_poke(
        ComponentId(7),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    ); // rst=1
    eng.apply_input_poke(
        ComponentId(6),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    ); // clk=1
    eng.step_single_tick();
    assert_eq!(read_byte_from_engine(&eng, 14), 0x00);
    assert_eq!(eng.node_state(NodeId(22)), Some(LogicLevel::Low));

    eng.apply_input_poke(
        ComponentId(7),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    ); // rst=0 while clk=1
    eng.step_single_tick();
    assert_eq!(read_byte_from_engine(&eng, 14), 0x00);
    Ok(())
}

#[test]
fn comp_023_to_027_multiplexers_selection_and_timing() -> Result<(), String> {
    let pins = |start: u32, count: u32| -> Vec<RawPinBinding> {
        (start..start + count).map(pin).collect()
    };
    // Nodes:
    // A = 0..7 (0xA5), B = 8..15 (0x3C), C = 16..23 (0xF0), D = 24..31 (0x09)
    // sel0 = 32, sel1 = 33
    // Outputs:
    // mux_2to1_1: 34
    // mux_2to1_4: 35..38
    // mux_2to1_8: 39..46
    // mux_4to1_1: 47
    // mux_4to1_4: 48..51
    let mut m2_4_in = pins(0, 4);
    m2_4_in.extend(pins(8, 4));
    m2_4_in.push(pin(32));

    let mut m2_8_in = pins(0, 8);
    m2_8_in.extend(pins(8, 8));
    m2_8_in.push(pin(32));

    let mut m4_4_in = pins(0, 4);
    m4_4_in.extend(pins(8, 4));
    m4_4_in.extend(pins(16, 4));
    m4_4_in.extend(pins(24, 4));
    m4_4_in.push(pin(32));
    m4_4_in.push(pin(33));

    let net = build_netlist(
        1,
        52,
        vec![
            input8_val_comp(1, 0, 0xA5),
            input8_val_comp(2, 8, 0x3C),
            input8_val_comp(3, 16, 0xF0),
            input8_val_comp(4, 24, 0x09),
            switch_comp(5, 32, 0), // sel0
            switch_comp(6, 33, 0), // sel1
            comp(
                7,
                "mux_2to1_1",
                vec![pin(0), pin(8), pin(32)],
                vec![pin(34)],
                RawComponentParams::default(),
            ),
            comp(
                8,
                "mux_2to1_4",
                m2_4_in,
                pins(35, 4),
                RawComponentParams::default(),
            ),
            comp(
                9,
                "mux_2to1_8",
                m2_8_in,
                pins(39, 8),
                RawComponentParams::default(),
            ),
            comp(
                10,
                "mux_4to1_1",
                vec![pin(0), pin(8), pin(16), pin(24), pin(32), pin(33)],
                vec![pin(47)],
                RawComponentParams::default(),
            ),
            comp(
                11,
                "mux_4to1_4",
                m4_4_in,
                pins(48, 4),
                RawComponentParams::default(),
            ),
        ],
    )?;

    let mut eng = SimEngine::new();
    eng.load_netlist(net.clone(), LoadMode::ColdReset, &[]);
    // sel=00 -> A (0xA5, low nibble 0x5, bit0=1)
    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(34)), Some(LogicLevel::High));
    assert_eq!(read_nibble_from_engine(&eng, 35), 0x5);
    assert_eq!(read_byte_from_engine(&eng, 39), 0xA5);
    assert_eq!(eng.node_state(NodeId(47)), Some(LogicLevel::High));
    assert_eq!(read_nibble_from_engine(&eng, 48), 0x5);

    // sel=01 -> B (0x3C, low nibble 0xC, bit0=0)
    eng.apply_input_poke(
        ComponentId(5),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    assert_eq!(read_byte_from_engine(&eng, 39), 0xA5); // 1-tick delay
    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(34)), Some(LogicLevel::Low));
    assert_eq!(read_nibble_from_engine(&eng, 35), 0xC);
    assert_eq!(read_byte_from_engine(&eng, 39), 0x3C);
    assert_eq!(eng.node_state(NodeId(47)), Some(LogicLevel::Low));
    assert_eq!(read_nibble_from_engine(&eng, 48), 0xC);

    // sel=10 -> C (0xF0, low nibble 0x0, bit0=0)
    eng.apply_input_poke(
        ComponentId(5),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.apply_input_poke(
        ComponentId(6),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(47)), Some(LogicLevel::Low));
    assert_eq!(read_nibble_from_engine(&eng, 48), 0x0);

    // sel=11 -> D (0x09, low nibble 0x9, bit0=1)
    eng.apply_input_poke(
        ComponentId(5),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(47)), Some(LogicLevel::High));
    assert_eq!(read_nibble_from_engine(&eng, 48), 0x9);

    // PreserveState keeps MUX outputs
    eng.load_netlist(net, LoadMode::PreserveState, &[]);
    assert_eq!(read_nibble_from_engine(&eng, 48), 0x9);
    Ok(())
}

#[test]
fn comp_028_to_032_wide_gates_and_xnor_truth_tables_and_tick0_settling() -> Result<(), String> {
    let pins = |start: u32, count: u32| -> Vec<RawPinBinding> {
        (start..start + count).map(pin).collect()
    };
    let net = build_netlist(
        1,
        15,
        vec![
            input8_val_comp(1, 0, 0x00),
            switch_comp(2, 8, 0),
            switch_comp(3, 9, 0),
            comp(
                4,
                "gate_and_4",
                pins(0, 4),
                vec![pin(10)],
                RawComponentParams::default(),
            ),
            comp(
                5,
                "gate_and_8",
                pins(0, 8),
                vec![pin(11)],
                RawComponentParams::default(),
            ),
            comp(
                6,
                "gate_nor_4",
                pins(0, 4),
                vec![pin(12)],
                RawComponentParams::default(),
            ),
            comp(
                7,
                "gate_nor_8",
                pins(0, 8),
                vec![pin(13)],
                RawComponentParams::default(),
            ),
            comp(
                8,
                "gate_xnor",
                vec![pin(8), pin(9)],
                vec![pin(14)],
                RawComponentParams::default(),
            ),
        ],
    )?;

    let mut eng = SimEngine::new();
    eng.load_netlist(net, LoadMode::ColdReset, &[]);
    // At Tick(0), all gate outputs start Low; Tick(1) settles NOR4, NOR8, XNOR to High
    assert_eq!(eng.node_state(NodeId(12)), Some(LogicLevel::Low));
    assert_eq!(eng.node_state(NodeId(13)), Some(LogicLevel::Low));
    assert_eq!(eng.node_state(NodeId(14)), Some(LogicLevel::Low));

    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(10)), Some(LogicLevel::Low));
    assert_eq!(eng.node_state(NodeId(11)), Some(LogicLevel::Low));
    assert_eq!(eng.node_state(NodeId(12)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(13)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(14)), Some(LogicLevel::High));

    // Byte = 0x0F -> AND4=1, AND8=0, NOR4=0, NOR8=0
    eng.apply_input_poke(
        ComponentId(1),
        InputKind::ByteSet,
        InputPayload::Byte(ByteValue(0x0F)),
    );
    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(10)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(11)), Some(LogicLevel::Low));
    assert_eq!(eng.node_state(NodeId(12)), Some(LogicLevel::Low));
    assert_eq!(eng.node_state(NodeId(13)), Some(LogicLevel::Low));

    // Byte = 0xFE -> AND4=0, AND8=0, NOR4=0, NOR8=0
    eng.apply_input_poke(
        ComponentId(1),
        InputKind::ByteSet,
        InputPayload::Byte(ByteValue(0xFE)),
    );
    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(10)), Some(LogicLevel::Low));
    assert_eq!(eng.node_state(NodeId(11)), Some(LogicLevel::Low));

    // Byte = 0xFF -> AND4=1, AND8=1
    eng.apply_input_poke(
        ComponentId(1),
        InputKind::ByteSet,
        InputPayload::Byte(ByteValue(0xFF)),
    );
    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(10)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(11)), Some(LogicLevel::High));

    // XNOR truth table: (0,1)->0, (1,0)->0, (1,1)->1
    eng.apply_input_poke(
        ComponentId(3),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(14)), Some(LogicLevel::Low));

    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(14)), Some(LogicLevel::High));

    eng.apply_input_poke(
        ComponentId(3),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(14)), Some(LogicLevel::Low));
    Ok(())
}

#[test]
fn comp_033_arith_alu_8_all_8_opcodes_flags_and_tick0_settling() -> Result<(), String> {
    let pins = |start: u32, count: u32| -> Vec<RawPinBinding> {
        (start..start + count).map(pin).collect()
    };
    // a=0..7, b=8..15, op=16..18 -> out=19..26, zero=27, carry=28, neg=29, ovf=30
    let mut alu_in = pins(0, 16);
    alu_in.extend([pin(16), pin(17), pin(18)]);
    let alu_out = pins(19, 12);

    let net = build_netlist(
        1,
        31,
        vec![
            input8_val_comp(1, 0, 0),
            input8_val_comp(2, 8, 0),
            switch_comp(3, 16, 0),
            switch_comp(4, 17, 0),
            switch_comp(5, 18, 0),
            comp(
                6,
                "arith_alu_8",
                alu_in,
                alu_out,
                RawComponentParams::default(),
            ),
        ],
    )?;

    let mut eng = SimEngine::new();
    eng.load_netlist(net, LoadMode::ColdReset, &[]);
    // Tick(0) -> Tick(1): 0 + 0 = 0 settles zero=1
    assert_eq!(eng.node_state(NodeId(27)), Some(LogicLevel::Low));
    eng.step_single_tick();
    assert_eq!(read_byte_from_engine(&eng, 19), 0x00);
    assert_eq!(eng.node_state(NodeId(27)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(28)), Some(LogicLevel::Low));
    assert_eq!(eng.node_state(NodeId(29)), Some(LogicLevel::Low));
    assert_eq!(eng.node_state(NodeId(30)), Some(LogicLevel::Low));

    let eval_alu = |eng: &mut SimEngine, a: u8, b: u8, op: u8| -> (u8, bool, bool, bool, bool) {
        eng.apply_input_poke(
            ComponentId(1),
            InputKind::ByteSet,
            InputPayload::Byte(ByteValue(a)),
        );
        eng.apply_input_poke(
            ComponentId(2),
            InputKind::ByteSet,
            InputPayload::Byte(ByteValue(b)),
        );
        eng.apply_input_poke(
            ComponentId(3),
            InputKind::SwitchSet,
            InputPayload::Bit(lvl(op & 1)),
        );
        eng.apply_input_poke(
            ComponentId(4),
            InputKind::SwitchSet,
            InputPayload::Bit(lvl((op >> 1) & 1)),
        );
        eng.apply_input_poke(
            ComponentId(5),
            InputKind::SwitchSet,
            InputPayload::Bit(lvl((op >> 2) & 1)),
        );
        eng.step_single_tick();
        (
            read_byte_from_engine(eng, 19),
            eng.node_state(NodeId(27)) == Some(LogicLevel::High),
            eng.node_state(NodeId(28)) == Some(LogicLevel::High),
            eng.node_state(NodeId(29)) == Some(LogicLevel::High),
            eng.node_state(NodeId(30)) == Some(LogicLevel::High),
        )
    };

    // ADD (0): carry, signed overflow, zero
    assert_eq!(
        eval_alu(&mut eng, 200, 100, 0),
        (44, false, true, false, false)
    );
    assert_eq!(
        eval_alu(&mut eng, 127, 1, 0),
        (128, false, false, true, true)
    );
    assert_eq!(
        eval_alu(&mut eng, 0xFF, 1, 0),
        (0, true, true, false, false)
    );

    // SUB (1): borrow, signed overflow, zero
    assert_eq!(
        eval_alu(&mut eng, 10, 3, 1),
        (7, false, false, false, false)
    );
    assert_eq!(
        eval_alu(&mut eng, 3, 10, 1),
        (249, false, true, true, false)
    );
    assert_eq!(eval_alu(&mut eng, 5, 5, 1), (0, true, false, false, false));
    assert_eq!(
        eval_alu(&mut eng, 0x80, 1, 1),
        (0x7F, false, false, false, true)
    );
    assert_eq!(
        eval_alu(&mut eng, 0x7F, 0xFF, 1),
        (0x80, false, true, true, true)
    );

    // ROL (2) & ROR (3)
    assert_eq!(
        eval_alu(&mut eng, 0x81, 0xFF, 2),
        (0x03, false, true, false, false)
    );
    assert_eq!(
        eval_alu(&mut eng, 0x40, 0x00, 2),
        (0x80, false, false, true, false)
    );
    assert_eq!(
        eval_alu(&mut eng, 0x81, 0xFF, 3),
        (0xC0, false, true, true, false)
    );
    assert_eq!(
        eval_alu(&mut eng, 0x02, 0x00, 3),
        (0x01, false, false, false, false)
    );

    // AND (4), OR (5), XOR (6)
    assert_eq!(
        eval_alu(&mut eng, 0xF0, 0x3C, 4),
        (0x30, false, false, false, false)
    );
    assert_eq!(
        eval_alu(&mut eng, 0x80, 0x01, 5),
        (0x81, false, false, true, false)
    );
    assert_eq!(
        eval_alu(&mut eng, 0xAA, 0xAA, 6),
        (0x00, true, false, false, false)
    );

    // NEG (7)
    assert_eq!(
        eval_alu(&mut eng, 0x00, 0xFF, 7),
        (0x00, true, false, false, false)
    );
    assert_eq!(
        eval_alu(&mut eng, 0x01, 0x00, 7),
        (0xFF, false, true, true, false)
    );
    assert_eq!(
        eval_alu(&mut eng, 0x80, 0x00, 7),
        (0x80, false, true, true, true)
    );
    Ok(())
}

#[test]
fn comp_034_io_ascii_display_scroll_clear_noop_rst_vram_and_preserve() -> Result<(), String> {
    let mut disp_in: Vec<RawPinBinding> = (0..8).map(pin).collect();
    disp_in.push(pin(8)); // clk
    disp_in.push(pin(9)); // rst

    let net = build_netlist(
        1,
        10,
        vec![
            input8_val_comp(1, 0, 0),
            switch_comp(2, 8, 0),
            switch_comp(3, 9, 0),
            comp(
                4,
                "io_ascii_display",
                disp_in,
                vec![],
                RawComponentParams::default(),
            ),
        ],
    )?;

    let mut eng = SimEngine::new();
    eng.load_netlist(net.clone(), LoadMode::ColdReset, &[]);
    assert_eq!(eng.vram_region_count(), 1);
    let info = eng
        .vram_region_info(VramSlot(0))
        .ok_or_else(|| "missing slot 0".to_string())?;
    assert_eq!(info.component_id, ComponentId(4));
    assert_eq!(info.width, 25);
    assert_eq!(info.height, 1);
    assert_eq!(info.pixel_format, VramPixelFormat::R8Unorm);
    assert_eq!(info.stride_bytes, 25);
    assert_eq!(info.byte_length, 25);
    assert_eq!(eng.vram_slice(VramSlot(0)), Some(&[0x20_u8; 25][..]));
    assert_eq!(eng.take_vram_dirty(VramSlot(0)), VramDirtyState::Dirty);
    assert_eq!(eng.take_vram_dirty(VramSlot(0)), VramDirtyState::Clean);

    let clock_byte = |eng: &mut SimEngine, b: u8| {
        eng.apply_input_poke(
            ComponentId(1),
            InputKind::ByteSet,
            InputPayload::Byte(ByteValue(b)),
        );
        eng.apply_input_poke(
            ComponentId(2),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::High),
        );
        eng.step_single_tick();
        eng.apply_input_poke(
            ComponentId(2),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::Low),
        );
        eng.step_single_tick();
    };

    // 0x00 is a no-op and must not mark dirty
    clock_byte(&mut eng, 0x00);
    assert_eq!(eng.take_vram_dirty(VramSlot(0)), VramDirtyState::Clean);

    // Push printable & non-printable replacement ('?')
    for &b in b"Hi\x01\x7F!" {
        clock_byte(&mut eng, b);
    }
    assert_eq!(eng.take_vram_dirty(VramSlot(0)), VramDirtyState::Dirty);
    let mut expected = [0x20_u8; 25];
    expected[20..25].copy_from_slice(b"Hi??!");
    assert_eq!(eng.vram_slice(VramSlot(0)), Some(&expected[..]));

    // PreserveState preserves text and marks VRAM dirty
    eng.load_netlist(net, LoadMode::PreserveState, &[]);
    assert_eq!(eng.take_vram_dirty(VramSlot(0)), VramDirtyState::Dirty);
    assert_eq!(eng.vram_slice(VramSlot(0)), Some(&expected[..]));

    // 0xFF clears screen to 25 spaces
    clock_byte(&mut eng, 0xFF);
    assert_eq!(eng.take_vram_dirty(VramSlot(0)), VramDirtyState::Dirty);
    assert_eq!(eng.vram_slice(VramSlot(0)), Some(&[0x20_u8; 25][..]));

    // Scroll > 25 chars ("ABCDEFGHIJKLMNOPQRSTUVWXYZ") -> drops 'A', shows "B..Z"
    for b in b'A'..=b'Z' {
        clock_byte(&mut eng, b);
    }
    assert_eq!(
        eng.vram_slice(VramSlot(0)),
        Some(&b"BCDEFGHIJKLMNOPQRSTUVWXYZ"[..])
    );

    // Async rst=1 clears immediately and prevents false edge on release while clk=1
    eng.apply_input_poke(
        ComponentId(1),
        InputKind::ByteSet,
        InputPayload::Byte(ByteValue(b'X')),
    );
    eng.apply_input_poke(
        ComponentId(3),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(eng.vram_slice(VramSlot(0)), Some(&[0x20_u8; 25][..]));
    eng.apply_input_poke(
        ComponentId(3),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.step_single_tick();
    assert_eq!(eng.vram_slice(VramSlot(0)), Some(&[0x20_u8; 25][..]));

    // Reset() clears back to spaces
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.step_single_tick();
    clock_byte(&mut eng, b'Z');
    eng.reset(&[]);
    assert_eq!(eng.take_vram_dirty(VramSlot(0)), VramDirtyState::Dirty);
    assert_eq!(eng.vram_slice(VramSlot(0)), Some(&[0x20_u8; 25][..]));
    Ok(())
}

#[test]
fn comp_035_mem_rw_64k_read_write_rom_rpc_preserve_and_reset() -> Result<(), String> {
    let pins = |start: u32, count: u32| -> Vec<RawPinBinding> {
        (start..start + count).map(pin).collect()
    };
    // addr_lo=0..7, addr_hi=8..15, din=16..23, rw=24, clk=25 -> dout=26..33
    let mut mem_in = pins(0, 24);
    mem_in.push(pin(24));
    mem_in.push(pin(25));

    let make_mem_net = |gen: u32, read_only: bool, chunk_b64: &str| {
        build_netlist(
            gen,
            34,
            vec![
                input8_val_comp(1, 0, 0),
                input8_val_comp(2, 8, 0),
                input8_val_comp(3, 16, 0),
                switch_comp(4, 24, 0), // rw (0=read, 1=write)
                switch_comp(5, 25, 0), // clk
                comp(
                    6,
                    "mem_rw_64k",
                    mem_in.clone(),
                    pins(26, 8),
                    RawComponentParams {
                        read_only: Some(read_only),
                        initial_chunks: Some(vec![RawMemoryChunk {
                            offset: 0x0100,
                            data_b64: chunk_b64.to_string(),
                        }]),
                        ..RawComponentParams::default()
                    },
                ),
            ],
        )
    };

    // "AB" = "QUI=" at 0x0100..0x0102
    let ram_net = make_mem_net(1, false, "QUI=")?;
    let mut eng = SimEngine::new();
    eng.load_netlist(ram_net, LoadMode::ColdReset, &[]);

    // Tick(0 -> 1) settles dout = mem[0x0000] = 0x00 without requiring any clk edge;
    // changing addr to 0x0101 while clk=0 & rw=0 reads 'B' (0x42) combinationally in 1 tick!
    eng.apply_input_poke(
        ComponentId(1),
        InputKind::ByteSet,
        InputPayload::Byte(ByteValue(0x01)),
    );
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::ByteSet,
        InputPayload::Byte(ByteValue(0x01)),
    );
    eng.step_single_tick();
    assert_eq!(read_byte_from_engine(&eng, 26), b'B');

    // Changing addr to 0x0100 while clk=0 & rw=0 reads 'A' (0x41) in 1 tick!
    eng.apply_input_poke(
        ComponentId(1),
        InputKind::ByteSet,
        InputPayload::Byte(ByteValue(0x00)),
    );
    eng.step_single_tick();
    assert_eq!(read_byte_from_engine(&eng, 26), b'A');

    // Point back to 0x0101 ('B')
    eng.apply_input_poke(
        ComponentId(1),
        InputKind::ByteSet,
        InputPayload::Byte(ByteValue(0x01)),
    );
    eng.step_single_tick();
    assert_eq!(read_byte_from_engine(&eng, 26), b'B');

    // Changing din/rw without clk rising does NOT mutate mem or dout
    eng.apply_input_poke(
        ComponentId(3),
        InputKind::ByteSet,
        InputPayload::Byte(ByteValue(0x99)),
    );
    eng.apply_input_poke(
        ComponentId(4),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(read_byte_from_engine(&eng, 26), b'B');

    // Write 0x99 to 0x0101 on rising clk with rw=1 -> write-through updates dout to 0x99 at T+1!
    eng.apply_input_poke(
        ComponentId(5),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(read_byte_from_engine(&eng, 26), 0x99);

    // copy_memory_slice confirms 0x99 was written
    let mut slice_buf = [0_u8; 2];
    eng.copy_memory_slice(ComponentId(6), MemoryOffset(0x0100), &mut slice_buf)
        .map_err(|e| e.to_string())?;
    assert_eq!(slice_buf, [b'A', 0x99]);

    // PreserveState switching readOnly -> true and initialChunks -> "CD" ("Q0Q=") keeps live RAM (0x99) & dout (0x99)!
    let rom_net = make_mem_net(2, true, "Q0Q=")?;
    eng.load_netlist(rom_net, LoadMode::PreserveState, &[]);
    assert_eq!(read_byte_from_engine(&eng, 26), 0x99);
    eng.copy_memory_slice(ComponentId(6), MemoryOffset(0x0100), &mut slice_buf)
        .map_err(|e| e.to_string())?;
    assert_eq!(slice_buf, [b'A', 0x99]);

    // Clocked write in ROM mode is ignored!
    eng.apply_input_poke(
        ComponentId(5),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.step_single_tick();
    eng.apply_input_poke(
        ComponentId(3),
        InputKind::ByteSet,
        InputPayload::Byte(ByteValue(0x77)),
    );
    eng.apply_input_poke(
        ComponentId(5),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    eng.copy_memory_slice(ComponentId(6), MemoryOffset(0x0100), &mut slice_buf)
        .map_err(|e| e.to_string())?;
    assert_eq!(slice_buf, [b'A', 0x99]);
    assert_eq!(read_byte_from_engine(&eng, 26), 0x99);

    // Direct write_memory_slice ignores read_only, preserves current_tick & dout synchronously,
    // and enqueues MemRw64k so the very next tick syncs dout to the written byte!
    let tick_before = eng.current_tick();
    eng.write_memory_slice(ComponentId(6), MemoryOffset(0x0100), &[0x12, 0x34])
        .map_err(|e| e.to_string())?;
    assert_eq!(eng.current_tick(), tick_before);
    assert_eq!(read_byte_from_engine(&eng, 26), 0x99);
    eng.copy_memory_slice(ComponentId(6), MemoryOffset(0x0100), &mut slice_buf)
        .map_err(|e| e.to_string())?;
    assert_eq!(slice_buf, [0x12, 0x34]);
    eng.step_single_tick();
    assert_eq!(read_byte_from_engine(&eng, 26), 0x34);
    // Also check advance_ticks after write_memory_slice does NOT skip idle queue
    eng.write_memory_slice(ComponentId(6), MemoryOffset(0x0101), &[0x56])
        .map_err(|e| e.to_string())?;
    assert_eq!(read_byte_from_engine(&eng, 26), 0x34);
    eng.advance_ticks(TickCount(1));
    assert_eq!(read_byte_from_engine(&eng, 26), 0x56);

    // Error variants on copy_memory_slice / write_memory_slice
    assert_eq!(
        eng.copy_memory_slice(ComponentId(999), MemoryOffset(0), &mut slice_buf),
        Err(MemoryAccessError::ComponentNotFound {
            component_id: ComponentId(999)
        })
    );
    assert_eq!(
        eng.copy_memory_slice(ComponentId(1), MemoryOffset(0), &mut slice_buf),
        Err(MemoryAccessError::NotAMemoryComponent {
            component_id: ComponentId(1)
        })
    );
    assert_eq!(
        eng.copy_memory_slice(ComponentId(6), MemoryOffset(0), &mut []),
        Err(MemoryAccessError::EmptySlice)
    );
    assert_eq!(
        eng.write_memory_slice(ComponentId(6), MemoryOffset(65_535), &[1, 2]),
        Err(MemoryAccessError::OutOfBounds {
            offset: MemoryOffset(65_535),
            length: 2
        })
    );

    // Reset restores new initial_chunks ("CD") and clears dout to 0 at Tick(0), settling to mem[addr] at Tick(1)
    eng.reset(&[]);
    assert_eq!(read_byte_from_engine(&eng, 26), 0x00);
    eng.copy_memory_slice(ComponentId(6), MemoryOffset(0x0100), &mut slice_buf)
        .map_err(|e| e.to_string())?;
    assert_eq!(slice_buf, [b'C', b'D']);
    // Point addr to 0x0100 and step 1 tick -> settles to 'C' without any clk edge
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::ByteSet,
        InputPayload::Byte(ByteValue(0x01)),
    );
    eng.step_single_tick();
    assert_eq!(read_byte_from_engine(&eng, 26), b'C');
    Ok(())
}

#[test]
fn comp_036_io_dot_matrix_16_raster_mapping_rst_vram_and_preserve() -> Result<(), String> {
    let mut dm_in: Vec<RawPinBinding> = (0..8).map(pin).collect();
    dm_in.push(pin(8)); // val
    dm_in.push(pin(9)); // clk
    dm_in.push(pin(10)); // rst

    let net = build_netlist(
        1,
        11,
        vec![
            input8_val_comp(1, 0, 0),
            switch_comp(2, 8, 1),  // val
            switch_comp(3, 9, 0),  // clk
            switch_comp(4, 10, 0), // rst
            comp(
                5,
                "io_dot_matrix_16",
                dm_in,
                vec![],
                RawComponentParams::default(),
            ),
        ],
    )?;

    let mut eng = SimEngine::new();
    eng.load_netlist(net.clone(), LoadMode::ColdReset, &[]);
    assert_eq!(eng.vram_region_count(), 1);
    let info = eng
        .vram_region_info(VramSlot(0))
        .ok_or_else(|| "missing slot 0".to_string())?;
    assert_eq!(info.component_id, ComponentId(5));
    assert_eq!(info.width, 16);
    assert_eq!(info.height, 16);
    assert_eq!(info.pixel_format, VramPixelFormat::R8Unorm);
    assert_eq!(info.stride_bytes, 16);
    assert_eq!(info.byte_length, 256);
    assert_eq!(eng.take_vram_dirty(VramSlot(0)), VramDirtyState::Dirty);

    // Write pixel (row=3, col=10) -> addr = 0x3A = 58
    eng.apply_input_poke(
        ComponentId(1),
        InputKind::ByteSet,
        InputPayload::Byte(ByteValue(0x3A)),
    );
    eng.apply_input_poke(
        ComponentId(3),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(eng.take_vram_dirty(VramSlot(0)), VramDirtyState::Dirty);
    let pixels = eng
        .vram_slice(VramSlot(0))
        .ok_or_else(|| "missing vram slice".to_string())?;
    assert_eq!(pixels[3 * 16 + 10], 0xFF);
    assert_eq!(pixels[0], 0x00);

    // Same-value write does not mark VRAM dirty
    eng.apply_input_poke(
        ComponentId(3),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.step_single_tick();
    eng.apply_input_poke(
        ComponentId(3),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(eng.take_vram_dirty(VramSlot(0)), VramDirtyState::Clean);

    // PreserveState preserves pixel buffer and marks dirty
    eng.load_netlist(net, LoadMode::PreserveState, &[]);
    assert_eq!(eng.take_vram_dirty(VramSlot(0)), VramDirtyState::Dirty);
    assert_eq!(
        eng.vram_slice(VramSlot(0))
            .and_then(|s| s.get(0x3A))
            .copied(),
        Some(0xFF)
    );

    // Async rst=1 clears all 256 pixels
    eng.apply_input_poke(
        ComponentId(4),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(eng.take_vram_dirty(VramSlot(0)), VramDirtyState::Dirty);
    assert_eq!(eng.vram_slice(VramSlot(0)), Some(&[0x00_u8; 256][..]));
    Ok(())
}

#[test]
fn sample_05_and_sample_06_topology_smoke_tests() -> Result<(), String> {
    // SAMPLE-05: 5-primitive combinatorial ROM Hello World ASCII Memory Loop with gate_and_8 0xFF reset
    let pins = |start: u32, count: u32| -> Vec<RawPinBinding> {
        (start..start + count).map(pin).collect()
    };
    // Nodes:
    // 0: clk, 2..9: ctr.q0..7, 10..17: mem.dout0..7, 18: and8.out (rst), 19: zero
    let mut mem_in = pins(2, 8);
    mem_in.extend(vec![pin(19); 16]); // a8..15=0, din0..7=0
    mem_in.push(pin(19)); // rw=0 (Read)
    mem_in.push(pin(19)); // clk=0 (unwired combinatorial ROM)

    let mut ascii_in = pins(10, 8);
    ascii_in.push(pin(0)); // clk
    ascii_in.push(pin(18)); // rst = 0xFF Detector.out

    let net_sample1 = build_netlist(
        1,
        20,
        vec![
            clock_comp(1, 0, 10),
            comp(
                3,
                "seq_counter_8",
                vec![pin(0), pin(18)],
                pins(2, 8),
                RawComponentParams::default(),
            ),
            comp(
                4,
                "mem_rw_64k",
                mem_in,
                pins(10, 8),
                RawComponentParams {
                    read_only: Some(true),
                    initial_chunks: Some(vec![RawMemoryChunk {
                        offset: 0,
                        data_b64: "SGVsbG8gV29ybGQgICAgIAD/".to_string(),
                    }]),
                    ..RawComponentParams::default()
                },
            ),
            comp(
                5,
                "gate_and_8",
                pins(10, 8),
                vec![pin(18)],
                RawComponentParams::default(),
            ),
            comp(
                6,
                "io_ascii_display",
                ascii_in,
                vec![],
                RawComponentParams::default(),
            ),
        ],
    )?;

    let mut eng = SimEngine::new();
    eng.load_netlist(net_sample1, LoadMode::ColdReset, &[]);

    // T=0->1 settles ROM.dout = 'H'
    eng.step_single_tick();
    assert_eq!(read_byte_from_engine(&eng, 10), b'H');

    // Advance to T=315 -> counter should have fed "Hello World     " (16 chars) into display
    eng.advance_ticks(TickCount(314));
    assert_eq!(eng.current_tick(), Tick(315));
    let mut expected_msg = [0x20_u8; 25];
    expected_msg[9..25].copy_from_slice(b"Hello World     ");
    assert_eq!(eng.vram_slice(VramSlot(0)), Some(&expected_msg[..]));

    // Advance to Tick 335 -> 0x00 at T=330 no-ops, 0xFF at T=332 resets counter & display by T=334
    eng.advance_ticks(TickCount(20));
    assert_eq!(eng.current_tick(), Tick(335));
    assert_eq!(eng.vram_slice(VramSlot(0)), Some(&[0x20_u8; 25][..]));
    assert_eq!(read_byte_from_engine(&eng, 2), 0x00);

    // Advance to Tick 355 -> restarts cleanly with single 'H' (zero duplicate 'H')
    eng.advance_ticks(TickCount(20));
    assert_eq!(eng.current_tick(), Tick(355));
    let mut expected_restart = [0x20_u8; 25];
    expected_restart[24] = b'H';
    assert_eq!(eng.vram_slice(VramSlot(0)), Some(&expected_restart[..]));

    // Deterministic VRAM slot ordering check: 2 displays in one netlist
    let mut disp_a_in = pins(0, 8);
    disp_a_in.push(pin(8));
    disp_a_in.push(pin(9));
    let mut dm_b_in = pins(0, 8);
    dm_b_in.push(pin(10));
    dm_b_in.push(pin(8));
    dm_b_in.push(pin(9));
    let net_vram_order = build_netlist(
        2,
        11,
        vec![
            comp(
                100,
                "io_ascii_display",
                disp_a_in,
                vec![],
                RawComponentParams::default(),
            ),
            comp(
                200,
                "io_dot_matrix_16",
                dm_b_in,
                vec![],
                RawComponentParams::default(),
            ),
        ],
    )?;
    eng.load_netlist(net_vram_order, LoadMode::ColdReset, &[]);
    assert_eq!(eng.vram_region_count(), 2);
    assert_eq!(
        eng.vram_region_info(VramSlot(0)).map(|i| i.component_id),
        Some(ComponentId(100))
    );
    assert_eq!(
        eng.vram_region_info(VramSlot(1)).map(|i| i.component_id),
        Some(ComponentId(200))
    );
    Ok(())
}

#[test]
fn comp_037_038_seq_reg_8_and_seq_reg_4_we_clk_rst_and_preserve() -> Result<(), String> {
    let pins = |start: u32, count: u32| -> Vec<RawPinBinding> {
        (start..start + count).map(pin).collect()
    };
    // Nodes: 0..7 data, 8 we, 9 clk, 10 rst, 11..18 reg8 q, 19..22 reg4 q
    let mut reg8_in = pins(0, 8);
    reg8_in.push(pin(8));
    reg8_in.push(pin(9));
    reg8_in.push(pin(10));

    let mut reg4_in = pins(0, 4);
    reg4_in.push(pin(8));
    reg4_in.push(pin(9));
    reg4_in.push(pin(10));

    let net = build_netlist(
        1,
        23,
        vec![
            input8_val_comp(1, 0, 0xA5),
            switch_comp(2, 8, 0),  // we
            switch_comp(3, 9, 0),  // clk
            switch_comp(4, 10, 0), // rst
            comp(
                5,
                "seq_reg_8",
                reg8_in,
                pins(11, 8),
                RawComponentParams::default(),
            ),
            comp(
                6,
                "seq_reg_4",
                reg4_in,
                pins(19, 4),
                RawComponentParams::default(),
            ),
        ],
    )?;

    let mut eng = SimEngine::new();
    eng.load_netlist(net.clone(), LoadMode::ColdReset, &[]);

    // Rising clk with we=0 holds 0x00
    eng.apply_input_poke(
        ComponentId(3),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(read_byte_from_engine(&eng, 11), 0x00);
    assert_eq!(read_nibble_from_engine(&eng, 19), 0x0);

    // Falling clk, set we=1, then rising clk captures 0xA5 (reg8) and 0x5 (reg4)
    eng.apply_input_poke(
        ComponentId(3),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.step_single_tick();
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.apply_input_poke(
        ComponentId(3),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(read_byte_from_engine(&eng, 11), 0xA5);
    assert_eq!(read_nibble_from_engine(&eng, 19), 0x5);

    // PreserveState preserves stored value and prev_clk=High (subsequent falling+rising with we=0 holds 0xA5)
    eng.load_netlist(net, LoadMode::PreserveState, &[]);
    assert_eq!(read_byte_from_engine(&eng, 11), 0xA5);
    assert_eq!(read_nibble_from_engine(&eng, 19), 0x5);

    // Async rst=1 clears immediately on next tick even while clk=1, and tracks prev_clk so releasing rst doesn't false-edge
    eng.apply_input_poke(
        ComponentId(4),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(read_byte_from_engine(&eng, 11), 0x00);
    assert_eq!(read_nibble_from_engine(&eng, 19), 0x0);

    eng.apply_input_poke(
        ComponentId(4),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.step_single_tick();
    assert_eq!(read_byte_from_engine(&eng, 11), 0x00);
    assert_eq!(read_nibble_from_engine(&eng, 19), 0x0);
    Ok(())
}

#[test]
fn comp_039_seq_pc_8_load_inc_combinatorial_cout_chain_and_preserve() -> Result<(), String> {
    let pins = |start: u32, count: u32| -> Vec<RawPinBinding> {
        (start..start + count).map(pin).collect()
    };
    // Nodes: 0..7 d, 8 load, 9 inc, 10 clk, 11 rst, 12..19 pc_lo.q, 20 pc_lo.cout, 21..28 pc_hi.q, 29 pc_hi.cout, 30..37 zero_d
    let mut pc_lo_in = pins(0, 8);
    pc_lo_in.extend([pin(8), pin(9), pin(10), pin(11)]);
    let mut pc_hi_in = pins(30, 8);
    pc_hi_in.extend([pin(8), pin(20), pin(10), pin(11)]);

    let mut pc_lo_out = pins(12, 8);
    pc_lo_out.push(pin(20));
    let mut pc_hi_out = pins(21, 8);
    pc_hi_out.push(pin(29));

    let net = build_netlist(
        1,
        38,
        vec![
            input8_val_comp(1, 0, 0xFE),
            switch_comp(2, 8, 0),  // load
            switch_comp(3, 9, 0),  // inc
            switch_comp(4, 10, 0), // clk
            switch_comp(5, 11, 0), // rst
            comp(
                6,
                "seq_pc_8",
                pc_lo_in,
                pc_lo_out,
                RawComponentParams::default(),
            ),
            comp(
                7,
                "seq_pc_8",
                pc_hi_in,
                pc_hi_out,
                RawComponentParams::default(),
            ),
        ],
    )?;

    let mut eng = SimEngine::new();
    eng.load_netlist(net.clone(), LoadMode::ColdReset, &[]);

    let pulse_clk = |e: &mut SimEngine| {
        e.apply_input_poke(
            ComponentId(4),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::High),
        );
        e.step_single_tick();
        e.apply_input_poke(
            ComponentId(4),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::Low),
        );
        e.step_single_tick();
    };

    // Load 0xFE into pc_lo (and 0x00 into pc_hi)
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    pulse_clk(&mut eng);
    assert_eq!(read_byte_from_engine(&eng, 12), 0xFE);
    assert_eq!(eng.node_state(NodeId(20)), Some(LogicLevel::Low));

    // Switch load=0, inc=1 -> count increments 0xFE -> 0xFF and cout becomes 1 immediately!
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.apply_input_poke(
        ComponentId(3),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    pulse_clk(&mut eng);
    assert_eq!(read_byte_from_engine(&eng, 12), 0xFF);
    assert_eq!(eng.node_state(NodeId(20)), Some(LogicLevel::High));
    assert_eq!(read_byte_from_engine(&eng, 21), 0x00);

    // Combinatorial cout check WITHOUT clock edge: toggling inc=0 drops cout to 0 in 1 tick; inc=1 restores cout=1 in 1 tick!
    eng.apply_input_poke(
        ComponentId(3),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(20)), Some(LogicLevel::Low));
    eng.apply_input_poke(
        ComponentId(3),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(20)), Some(LogicLevel::High));

    // Toggle load=1 at count=0xFF without clock edge -> cout drops to 0 in 1 tick!
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(20)), Some(LogicLevel::Low));
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(20)), Some(LogicLevel::High));

    // Rising clock wraps pc_lo 0xFF -> 0x00 AND ripples carry into pc_hi (0x00 -> 0x01)
    pulse_clk(&mut eng);
    assert_eq!(read_byte_from_engine(&eng, 12), 0x00);
    assert_eq!(read_byte_from_engine(&eng, 21), 0x01);
    assert_eq!(eng.node_state(NodeId(20)), Some(LogicLevel::Low));

    // PreserveState keeps count=0x00 / 0x01
    eng.load_netlist(net, LoadMode::PreserveState, &[]);
    assert_eq!(read_byte_from_engine(&eng, 21), 0x01);

    // Async rst=1 clears both
    eng.apply_input_poke(
        ComponentId(5),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(read_byte_from_engine(&eng, 12), 0x00);
    assert_eq!(read_byte_from_engine(&eng, 21), 0x00);
    Ok(())
}

#[test]
fn comp_040_seq_regfile_4x8_dual_comb_read_clocked_write_and_reset() -> Result<(), String> {
    let pins = |start: u32, count: u32| -> Vec<RawPinBinding> {
        (start..start + count).map(pin).collect()
    };
    // Nodes: 0..7 din, 8..9 wa, 10 we, 11..12 ra, 13..14 rb, 15 clk, 16 rst -> 17..24 qa, 25..32 qb
    let mut rf_in = pins(0, 8);
    rf_in.extend([
        pin(8),
        pin(9),
        pin(10),
        pin(11),
        pin(12),
        pin(13),
        pin(14),
        pin(15),
        pin(16),
    ]);

    let net = build_netlist(
        1,
        33,
        vec![
            input8_val_comp(1, 0, 0x33),
            switch_comp(2, 8, 0),   // wa0
            switch_comp(3, 9, 0),   // wa1
            switch_comp(4, 10, 0),  // we
            switch_comp(5, 11, 0),  // ra0
            switch_comp(6, 12, 0),  // ra1
            switch_comp(7, 13, 0),  // rb0
            switch_comp(8, 14, 0),  // rb1
            switch_comp(9, 15, 0),  // clk
            switch_comp(10, 16, 0), // rst
            comp(
                11,
                "seq_regfile_4x8",
                rf_in,
                pins(17, 16),
                RawComponentParams::default(),
            ),
        ],
    )?;

    let mut eng = SimEngine::new();
    eng.load_netlist(net.clone(), LoadMode::ColdReset, &[]);

    let pulse_clk = |e: &mut SimEngine| {
        e.apply_input_poke(
            ComponentId(9),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::High),
        );
        e.step_single_tick();
        e.apply_input_poke(
            ComponentId(9),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::Low),
        );
        e.step_single_tick();
    };

    // Write R2 = 0x42 while ra=0, rb=2 -> write-through updates qb immediately on rising clk!
    eng.apply_input_poke(
        ComponentId(1),
        InputKind::ByteSet,
        InputPayload::Byte(ByteValue(0x42)),
    );
    eng.apply_input_poke(
        ComponentId(3),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    ); // wa=2
    eng.apply_input_poke(
        ComponentId(8),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    ); // rb=2
    eng.apply_input_poke(
        ComponentId(4),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    ); // we=1
    pulse_clk(&mut eng);
    assert_eq!(read_byte_from_engine(&eng, 17), 0x00); // qa (R0)
    assert_eq!(read_byte_from_engine(&eng, 25), 0x42); // qb (R2)

    // Write R3 = 0x77, then switch ra=3, rb=2 WITHOUT a clock edge -> combinatorial read in 1 tick!
    eng.apply_input_poke(
        ComponentId(1),
        InputKind::ByteSet,
        InputPayload::Byte(ByteValue(0x77)),
    );
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    ); // wa=3
    pulse_clk(&mut eng);

    eng.apply_input_poke(
        ComponentId(5),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.apply_input_poke(
        ComponentId(6),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    ); // ra=3
    eng.step_single_tick();
    assert_eq!(read_byte_from_engine(&eng, 17), 0x77);
    assert_eq!(read_byte_from_engine(&eng, 25), 0x42);

    // PreserveState retains all 4 registers
    eng.load_netlist(net, LoadMode::PreserveState, &[]);
    assert_eq!(read_byte_from_engine(&eng, 17), 0x77);
    assert_eq!(read_byte_from_engine(&eng, 25), 0x42);

    // Async rst=1 clears all registers and outputs in 1 tick
    eng.apply_input_poke(
        ComponentId(10),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(read_byte_from_engine(&eng, 17), 0x00);
    assert_eq!(read_byte_from_engine(&eng, 25), 0x00);
    Ok(())
}

#[test]
fn comp_041_seq_ring_4_initial_settle_advance_halt_reset_and_preserve() -> Result<(), String> {
    let pins = |start: u32, count: u32| -> Vec<RawPinBinding> {
        (start..start + count).map(pin).collect()
    };
    let net = build_netlist(
        1,
        7,
        vec![
            switch_comp(1, 0, 0), // clk
            switch_comp(2, 1, 0), // halt
            switch_comp(3, 2, 0), // rst
            comp(
                4,
                "seq_ring_4",
                vec![pin(0), pin(1), pin(2)],
                pins(3, 4),
                RawComponentParams::default(),
            ),
        ],
    )?;

    let mut eng = SimEngine::new();
    eng.load_netlist(net.clone(), LoadMode::ColdReset, &[]);
    // At Tick(0), outputs are 0; Tick(0->1) settles t0=1 (0b0001)
    assert_eq!(read_nibble_from_engine(&eng, 3), 0b0000);
    eng.step_single_tick();
    assert_eq!(read_nibble_from_engine(&eng, 3), 0b0001);

    let pulse_clk = |e: &mut SimEngine| {
        e.apply_input_poke(
            ComponentId(1),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::High),
        );
        e.step_single_tick();
        e.apply_input_poke(
            ComponentId(1),
            InputKind::SwitchSet,
            InputPayload::Bit(LogicLevel::Low),
        );
        e.step_single_tick();
    };

    pulse_clk(&mut eng);
    assert_eq!(read_nibble_from_engine(&eng, 3), 0b0010); // T1
    pulse_clk(&mut eng);
    assert_eq!(read_nibble_from_engine(&eng, 3), 0b0100); // T2

    // halt=1 freezes at T2 across clock edges
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    pulse_clk(&mut eng);
    assert_eq!(read_nibble_from_engine(&eng, 3), 0b0100);

    // halt=0 resumes T2 -> T3 -> T0
    eng.apply_input_poke(
        ComponentId(2),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    pulse_clk(&mut eng);
    assert_eq!(read_nibble_from_engine(&eng, 3), 0b1000); // T3

    eng.load_netlist(net, LoadMode::PreserveState, &[]);
    assert_eq!(read_nibble_from_engine(&eng, 3), 0b1000);

    pulse_clk(&mut eng);
    assert_eq!(read_nibble_from_engine(&eng, 3), 0b0001); // wraps to T0

    // Advance to T1 then async rst=1 resets back to T0
    pulse_clk(&mut eng);
    assert_eq!(read_nibble_from_engine(&eng, 3), 0b0010);
    eng.apply_input_poke(
        ComponentId(3),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(read_nibble_from_engine(&eng, 3), 0b0001);
    Ok(())
}

#[test]
fn comp_042_to_045_decoders_and_wide_muxes() -> Result<(), String> {
    let pins = |start: u32, count: u32| -> Vec<RawPinBinding> {
        (start..start + count).map(pin).collect()
    };
    // Nodes:
    // 0..7: a (0x11), 8..15: b (0x22), 16..23: c (0x44), 24..31: d (0x88)
    // 32: sel0, 33: sel1, 34: sel2, 35: en
    // 36..39: dec2to4.y, 40..47: dec3to8.y, 48..55: mux4to1_8.out, 56: mux8to1_1.out
    let mut mux4_in = pins(0, 32);
    mux4_in.push(pin(32));
    mux4_in.push(pin(33));

    let mut mux8_in = pins(0, 8);
    mux8_in.extend([pin(32), pin(33), pin(34)]);

    let net = build_netlist(
        1,
        57,
        vec![
            input8_val_comp(1, 0, 0x11),
            input8_val_comp(2, 8, 0x22),
            input8_val_comp(3, 16, 0x44),
            input8_val_comp(4, 24, 0x88),
            switch_comp(5, 32, 0), // sel0
            switch_comp(6, 33, 0), // sel1
            switch_comp(7, 34, 0), // sel2
            switch_comp(8, 35, 0), // en
            comp(
                9,
                "dec_2to4",
                vec![pin(32), pin(33), pin(35)],
                pins(36, 4),
                RawComponentParams::default(),
            ),
            comp(
                10,
                "dec_3to8",
                vec![pin(32), pin(33), pin(34), pin(35)],
                pins(40, 8),
                RawComponentParams::default(),
            ),
            comp(
                11,
                "mux_4to1_8",
                mux4_in,
                pins(48, 8),
                RawComponentParams::default(),
            ),
            comp(
                12,
                "mux_8to1_1",
                mux8_in,
                vec![pin(56)],
                RawComponentParams::default(),
            ),
        ],
    )?;

    let mut eng = SimEngine::new();
    eng.load_netlist(net.clone(), LoadMode::ColdReset, &[]);

    // Tick 1: en=0 -> decoders output 0; sel=0 -> mux4to1_8 outputs 0x11, mux8to1_1 outputs bit0(0x11)=1
    eng.step_single_tick();
    assert_eq!(read_nibble_from_engine(&eng, 36), 0x0);
    assert_eq!(read_byte_from_engine(&eng, 40), 0x00);
    assert_eq!(read_byte_from_engine(&eng, 48), 0x11);
    assert_eq!(eng.node_state(NodeId(56)), Some(LogicLevel::High));

    // Enable decoders and test sel=5 (sel0=1, sel1=0, sel2=1) -> dec2to4=0b0010, dec3to8=0b0010_0000, mux4to1_8=0x22, mux8to1_1=bit5(0x11)=0
    eng.apply_input_poke(
        ComponentId(8),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.apply_input_poke(
        ComponentId(5),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.apply_input_poke(
        ComponentId(7),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.step_single_tick();
    assert_eq!(read_nibble_from_engine(&eng, 36), 1 << 1);
    assert_eq!(read_byte_from_engine(&eng, 40), 1 << 5);
    assert_eq!(read_byte_from_engine(&eng, 48), 0x22);
    assert_eq!(eng.node_state(NodeId(56)), Some(LogicLevel::Low));

    // sel=3 (sel0=1, sel1=1, sel2=0) -> dec2to4=0b1000, dec3to8=0b0000_1000, mux4to1_8=0x88, mux8to1_1=bit3(0x11)=0
    // Test bit4 (sel=4: sel0=0, sel1=0, sel2=1) -> mux8to1_1=bit4(0x11)=1
    eng.apply_input_poke(
        ComponentId(6),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::High),
    );
    eng.apply_input_poke(
        ComponentId(7),
        InputKind::SwitchSet,
        InputPayload::Bit(LogicLevel::Low),
    );
    eng.step_single_tick();
    assert_eq!(read_nibble_from_engine(&eng, 36), 1 << 3);
    assert_eq!(read_byte_from_engine(&eng, 40), 1 << 3);
    assert_eq!(read_byte_from_engine(&eng, 48), 0x88);

    // PreserveState keeps outputs stable
    eng.load_netlist(net, LoadMode::PreserveState, &[]);
    assert_eq!(read_byte_from_engine(&eng, 48), 0x88);
    Ok(())
}

#[test]
fn comp_046_047_io_ascii_input_and_io_const_1() -> Result<(), String> {
    let pins = |start: u32, count: u32| -> Vec<RawPinBinding> {
        (start..start + count).map(pin).collect()
    };

    let make_net = |gen: u32, ascii_val: Option<u64>| {
        build_netlist(
            gen,
            10,
            vec![
                comp(
                    1,
                    "io_ascii_input",
                    vec![],
                    pins(0, 8),
                    RawComponentParams {
                        value: ascii_val,
                        ..RawComponentParams::default()
                    },
                ),
                comp(
                    2,
                    "io_const_1",
                    vec![],
                    vec![pin(8)],
                    RawComponentParams::default(),
                ),
                gate1_comp(3, "gate_not", 8, 9),
            ],
        )
    };

    let net_default = make_net(1, None)?;
    let mut eng = SimEngine::new();
    eng.load_netlist(net_default.clone(), LoadMode::ColdReset, &[]);

    // At Tick(0): io_ascii_input defaults to 65 ('A'); io_const_1 starts Low and settles High on Tick(0->1)
    assert_eq!(read_byte_from_engine(&eng, 0), 65);
    assert_eq!(eng.node_state(NodeId(8)), Some(LogicLevel::Low));
    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(8)), Some(LogicLevel::High));
    assert_eq!(eng.node_state(NodeId(9)), Some(LogicLevel::High)); // gate_not saw 0 at T=0 -> High at T=1
    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(9)), Some(LogicLevel::Low)); // gate_not saw 1 at T=1 -> Low at T=2

    // ByteSet poke updates io_ascii_input immediately (0-delay)
    assert_eq!(
        eng.apply_input_poke(
            ComponentId(1),
            InputKind::ByteSet,
            InputPayload::Byte(ByteValue(b'Z')),
        ),
        PokeOutcome::Applied
    );
    assert_eq!(read_byte_from_engine(&eng, 0), b'Z');

    // PreserveState with unchanged default preserves poked 'Z' and keeps io_const_1 High
    eng.load_netlist(net_default, LoadMode::PreserveState, &[]);
    assert_eq!(read_byte_from_engine(&eng, 0), b'Z');
    assert_eq!(eng.node_state(NodeId(8)), Some(LogicLevel::High));

    // PreserveState with changed default (e.g. Inspector edit to '!') updates immediately
    let net_edited = make_net(2, Some(u64::from(b'!')))?;
    eng.load_netlist(net_edited, LoadMode::PreserveState, &[]);
    assert_eq!(read_byte_from_engine(&eng, 0), b'!');

    // Reset restores io_ascii_input to default ('!') and resets io_const_1 to Low -> settles High on Tick(0->1)
    eng.apply_input_poke(
        ComponentId(1),
        InputKind::ByteSet,
        InputPayload::Byte(ByteValue(b'?')),
    );
    eng.reset(&[]);
    assert_eq!(read_byte_from_engine(&eng, 0), b'!');
    assert_eq!(eng.node_state(NodeId(8)), Some(LogicLevel::Low));
    eng.step_single_tick();
    assert_eq!(eng.node_state(NodeId(8)), Some(LogicLevel::High));
    Ok(())
}
