// docs:start
use rally::types::{
    Addressing, CreateResponseRequest, FunctionCallOutput, FunctionTool, Input, Item, Message, Participant,
};
// docs:end

#[tokio::main]
async fn main() -> Result<(), rally::Error> {
    // docs:start
    let client = rally::Client::from_env()?;

    let mut transcript: Vec<Item> =
        vec![Message::user("Atlas, am I free at noon?").with_author("p_theo").into()];
    let mut request = CreateResponseRequest {
        participants: Some(vec![Participant::new("p_maya", "Maya"), Participant::new("p_theo", "Theo")]),
        addressing: Some(Addressing { agent_name: Some("Atlas".into()), ..Default::default() }),
        tools: Some(vec![
            FunctionTool::new("read_calendar")
                .with_description("Reads the asker's calendar for today.")
                .into(),
        ]),
        ..CreateResponseRequest::new("deepseek/deepseek-v4.1-flash-1214", transcript.clone())
    };

    let response = client.responses().create(&request).await?;
    for item in response.output {
        transcript.push(item.clone());
        if let Item::FunctionCall(call) = item {
            // Run the call as the person it acts for, never as whoever typed last.
            let person = call.on_behalf_of.flatten();
            let output = read_calendar(person.as_deref());
            transcript.push(FunctionCallOutput::new(call.call_id, output).into());
        }
    }

    request.input = Some(Input::from(transcript));
    let response = client.responses().create(&request).await?;
    println!("{}", response.output_text());
    // docs:end
    Ok(())
}

fn read_calendar(participant_id: Option<&str>) -> String {
    format!("{} is free from 12:00 to 13:30", participant_id.unwrap_or("no one"))
}
