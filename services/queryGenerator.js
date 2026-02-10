import axios from 'axios';
import { getSchemaLoader } from './ontologyLoader.js';
import { runSelect } from './graphdbClient.js';

const LLM_URL = process.env.LLM_URL || "https://openrouter.ai/api/v1/chat/completions";
const LLM_MODEL = process.env.LLM_MODEL || "google/gemini-2.0-flash-exp:free";

/**
 * Convert natural language question to SPARQL query using LLM
 */
export async function generateSPARQL(question) {
  try {
    // Load schema for context
    const schema = await getSchemaLoader();
    const schemaContext = schema.getSchemaContext();
    
    const schemaDescription = `
Ontology Schema:

Classes:
${schemaContext.classes.map(c => `- ${c.name}: ${c.comment || c.label}`).join('\n')}

Object Properties:
${schemaContext.objectProperties.map(p => `- ${p.name}: connects ${p.domain} to ${p.range}`).join('\n')}

Datatype Properties:
${schemaContext.datatypeProperties.map(p => `- ${p.name} (domain: ${p.domain})`).join('\n')}

Predefined Instances:
${schemaContext.individuals.map(i => `- ${i.name} (${i.type})`).join('\n')}

Namespace: <http://localhost:3000/ontology/dx#>
`;

    console.log(`🤖 Generating SPARQL for question: "${question}"`);
    
    const res = await axios.post(
      LLM_URL,
      {
        model: LLM_MODEL,
        messages: [
          {
            role: "system",
            content: `You are a SPARQL query generator expert. Generate valid SPARQL SELECT queries based on the ontology schema.

${schemaDescription}

IMPORTANT RULES:
1. Use PREFIX declarations: PREFIX : <http://localhost:3000/ontology/dx#>
   Also include: PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
2. Always use proper SPARQL syntax
3. Return ONLY the SPARQL query, no explanations
4. Use FILTER for numerical/text comparisons and text search
5. Use proper property paths for traversing relationships
6. Add LIMIT clause if not specified (default: 100)

CRITICAL - Property Usage:
- Organization: :organizationName
- Location: :locationName (province/city), :regionName (region: ภาคเหนือ, ภาคกลาง, ภาคตะวันออกเฉียงเหนือ, ภาคใต้)
- TechProduct: :productName
- DXProject: :projectName, :projectDescription
- Projects link to locations: ?project :hasProjectDetail ?location . ?location :locationName ?locationName ; :regionName ?regionName

CRITICAL - Business Type / Industry Search:
- Business types are stored in :projectDescription (e.g., "ธุรกิจ: โรงแรม", "ธุรกิจ: โลจิสติกส์", "ธุรกิจ: โรงสีข้าว")
- Project duration is also in :projectDescription (e.g., "ระยะเวลา: 4 เดือน")
- ROI is in :projectDescription (e.g., "ROI: 95.75%", "ROI: 432,000 บาท")
- Search using: ?project :projectDescription ?desc . FILTER(CONTAINS(LCASE(?desc), "โรงแรม"))

CRITICAL - Location Search:
- Search by province: ?location :locationName ?locName . FILTER(CONTAINS(LCASE(?locName), "กำแพงเพชร"))
- Search by region: ?location :regionName ?region . FILTER(?region = "ภาคกลาง")
- Exact region match: FILTER(?region = "ภาคเหนือ") or FILTER(?region = "ภาคใต้") or FILTER(?region = "ภาคกลาง") or FILTER(?region = "ภาคตะวันออกเฉียงเหนือ")

CRITICAL - Search Strategy:
- DO NOT use hard-coded URIs like :CitizenCare2_0
- Instead, use variables and FILTER to search by properties
- For project names: ?project :projectName ?name . FILTER(CONTAINS(LCASE(?name), "citizen care"))
- For organizations: ?org a :Organization ; :organizationName ?orgName . FILTER(CONTAINS(LCASE(?orgName), "search"))
- For provinces: ?location a :Location ; :locationName ?locationName . FILTER(CONTAINS(LCASE(?locationName), "กำแพงเพชร"))
- For regions: ?location a :Location ; :regionName ?regionName . FILTER(?regionName = "ภาคกลาง")
- For business types: ?project :projectDescription ?desc . FILTER(CONTAINS(LCASE(?desc), "โรงแรม"))
- For ROI: ?project :projectDescription ?desc . FILTER(CONTAINS(?desc, "ROI:") && CONTAINS(?desc, "100%"))
- Always use LCASE() and CONTAINS() for flexible text matching

CRITICAL - Aggregation Queries (COUNT, GROUP BY, ORDER BY):
Use for questions about "most", "least", "how many", "count", "total":

Example 1 - Count organizations by location:
PREFIX : <http://localhost:3000/ontology/dx#>

SELECT ?locationName (COUNT(DISTINCT ?org) AS ?count) WHERE {
  ?project a :DXProject ;
           :hasProjectDetail ?org, ?location .
  ?org a :Organization .
  ?location a :Location ;
            :locationName ?locationName .
} 
GROUP BY ?locationName 
ORDER BY DESC(?count) 
LIMIT 10

Example 2 - Find tech products used by hotels:
PREFIX : <http://localhost:3000/ontology/dx#>

SELECT ?productName WHERE {
  ?project a :DXProject ;
           :projectDescription ?desc ;
           :hasTechProduct ?tech .
  ?tech :productName ?productName .
  FILTER(CONTAINS(LCASE(?desc), "โรงแรม") || CONTAINS(LCASE(?desc), "hotel") || CONTAINS(LCASE(?desc), "รีสอร์ท"))
}
GROUP BY ?productName
LIMIT 20

Example 3 - Find organizations in logistics industry:
PREFIX : <http://localhost:3000/ontology/dx#>

SELECT ?orgName WHERE {
  ?project a :DXProject ;
           :projectDescription ?desc ;
           :hasProjectDetail ?org .
  ?org a :Organization ;
       :organizationName ?orgName .
  FILTER(CONTAINS(LCASE(?desc), "โลจิสติกส์") || CONTAINS(LCASE(?desc), "logistics") || CONTAINS(LCASE(?desc), "ขนส่ง"))
}
LIMIT 20

Example 4 - Count projects by duration ≤ 4 months:
PREFIX : <http://localhost:3000/ontology/dx#>

SELECT ?orgName WHERE {
  ?project a :DXProject ;
           :projectDescription ?desc ;
           :hasProjectDetail ?org .
  ?org a :Organization ;
       :organizationName ?orgName .
  FILTER(CONTAINS(?desc, "ระยะเวลา: 3 เดือน") || CONTAINS(?desc, "ระยะเวลา: 4 เดือน"))
}
LIMIT 50

Example 5 - Simple search:
WRONG: :CitizenCare2_0 :hasTechProduct ?tech .
RIGHT: ?project a :DXProject ; :projectName ?name ; :hasTechProduct ?tech . FILTER(CONTAINS(LCASE(?name), "citizen care"))

Example 6 - "บริษัทโรงสีข้าวใช้เทคโนโลยีอะไร" (Rice mill companies use what technology):
PREFIX : <http://localhost:3000/ontology/dx#>

SELECT DISTINCT ?projectName ?orgName ?desc WHERE {
  ?project a :DXProject ;
           :projectName ?projectName ;
           :projectDescription ?desc ;
           :hasProjectDetail ?org .
  ?org a :Organization ;
       :organizationName ?orgName .
  FILTER(CONTAINS(LCASE(?desc), "โรงสี") || CONTAINS(LCASE(?orgName), "โรงสี"))
}
LIMIT 20

NOTE: Technology names are in :projectDescription text. Look for keywords like "EasyRice", "IoT", etc.

Example 7 - "บริษัทที่เกี่ยวกับโรงแรมต้องการเทคโนโลยีด้านใดบ้าง" (Hotel companies need what technology):
PREFIX : <http://localhost:3000/ontology/dx#>

SELECT DISTINCT ?projectName ?orgName ?desc WHERE {
  ?project a :DXProject ;
           :projectName ?projectName ;
           :projectDescription ?desc ;
           :hasProjectDetail ?org .
  ?org a :Organization ;
       :organizationName ?orgName .
  FILTER(CONTAINS(LCASE(?desc), "โรงแรม") || CONTAINS(LCASE(?desc), "hotel") || CONTAINS(LCASE(?desc), "รีสอร์ท") || CONTAINS(LCASE(?orgName), "โรงแรม"))
}
LIMIT 20

NOTE: Technology details are embedded in :projectDescription. Extract software/system names from the text.

Example 8 - "บริษัทในจังหวัดกำแพงเพชรมีกี่บริษัท" (How many companies in Kamphaeng Phet province):
PREFIX : <http://localhost:3000/ontology/dx#>

SELECT (COUNT(DISTINCT ?org) as ?count) WHERE {
  ?project a :DXProject ;
           :hasProjectDetail ?org, ?location .
  ?org a :Organization .
  ?location a :Location ;
            :locationName ?locationName .
  FILTER(CONTAINS(LCASE(?locationName), "กำแพงเพชร"))
}

Example 9 - "ภาคกลางมีโครงการกี่โครงการ" (How many projects in Central region):
PREFIX : <http://localhost:3000/ontology/dx#>

SELECT (COUNT(DISTINCT ?project) as ?count) WHERE {
  ?project a :DXProject ;
           :hasProjectDetail ?location .
  ?location a :Location ;
            :regionName ?regionName .
  FILTER(?regionName = "ภาคกลาง")
}

Example 10 - "โครงการในภาคเหนือมี ROI เกิน 100% มีอะไรบ้าง" (Projects in North region with ROI > 100%):
PREFIX : <http://localhost:3000/ontology/dx#>

SELECT ?projectName ?orgName ?desc ?locationName WHERE {
  ?project a :DXProject ;
           :projectName ?projectName ;
           :projectDescription ?desc ;
           :hasProjectDetail ?org, ?location .
  ?org a :Organization ;
       :organizationName ?orgName .
  ?location a :Location ;
            :locationName ?locationName ;
            :regionName ?regionName .
  FILTER(?regionName = "ภาคเหนือ" && CONTAINS(?desc, "ROI:") && (CONTAINS(?desc, "100%") || CONTAINS(?desc, "200%") || CONTAINS(?desc, "1200%")))
}
LIMIT 20

Example 11 - "โครงการใดเกี่ยวข้องกับ Smart Manufacturing" (Which projects related to Smart Manufacturing):
PREFIX : <http://localhost:3000/ontology/dx#>

SELECT ?projectName ?desc WHERE {
  ?project a :DXProject ;
           :projectName ?projectName ;
           :projectDescription ?desc .
  FILTER(CONTAINS(LCASE(?desc), "smart manufacturing") || CONTAINS(LCASE(?desc), "iot") || CONTAINS(LCASE(?desc), "อุตสาหกรรม"))
}
LIMIT 20

Example 12 - "จังหวัดใดมีจำนวนบริษัทที่ลงทะเบียนมากที่สุด" (Which province has most companies):
PREFIX : <http://localhost:3000/ontology/dx#>

SELECT ?locationName (COUNT(DISTINCT ?project) as ?count) WHERE {
  ?project a :DXProject ;
           :hasProjectDetail ?location .
  ?location a :Location ;
            :locationName ?locationName .
}
GROUP BY ?locationName
ORDER BY DESC(?count)
LIMIT 10

CRITICAL - Video/Photo/Resources/Links Search:
When asked for "video", "photo", "image", "link", "URL", "evidence", "resources", "ไฟล์", "รูปภาพ", "วิดีโอ", "ลิงค์":
- ALWAYS include :projectDescription in SELECT
- URLs are stored in :projectDescription with format: "Description | Resources: [URL1], [URL2]"

Example 13 - "Video or photo evidence of OTOD AI projects in Phuket and Krabi" (หาวิดีโอหรือรูปภาพโครงการ OTOD AI ในจังหวัดภูเก็ตและกระบี่):
PREFIX : <http://localhost:3000/ontology/dx#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>

SELECT DISTINCT ?projectName ?projectDescription ?locationName WHERE {
  ?project a :DXProject ;
           rdfs:label ?projectName ;
           :projectDescription ?projectDescription ;
           :hasProjectDetail ?location .
  ?location a :Location ;
            :locationName ?locationName .
  FILTER(CONTAINS(LCASE(?projectName), "otod") || CONTAINS(LCASE(?projectDescription), "otod"))
  FILTER(CONTAINS(LCASE(?locationName), "ภูเก็ต") || CONTAINS(LCASE(?locationName), "กระบี่") || CONTAINS(LCASE(?locationName), "phuket") || CONTAINS(LCASE(?locationName), "krabi"))
  FILTER(CONTAINS(?projectDescription, "http") || CONTAINS(?projectDescription, "www.") || CONTAINS(?projectDescription, "Resources:"))
}
LIMIT 20

Example 14 - "Show me links/resources for Smart Agriculture projects" (ขอลิงค์โครงการเกษตรอัจฉริยะ):
PREFIX : <http://localhost:3000/ontology/dx#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>

SELECT DISTINCT ?projectName ?projectDescription WHERE {
  ?project a :DXProject ;
           rdfs:label ?projectName ;
           :projectDescription ?projectDescription .
  FILTER(CONTAINS(LCASE(?projectName), "agriculture") || CONTAINS(LCASE(?projectName), "เกษตร") || CONTAINS(LCASE(?projectDescription), "เกษตร"))
  FILTER(CONTAINS(?projectDescription, "http") || CONTAINS(?projectDescription, "Resources:"))
}
LIMIT 20`
          },
          {
            role: "user",
            content: `Generate a SPARQL SELECT query for this question:

"${question}"

Return ONLY the SPARQL query.`
          }
        ],
        temperature: 0.2,
        max_tokens: 1000
      },
      {
        headers: {
          Authorization: `Bearer ${process.env.API_KEY}`,
          "Content-Type": "application/json",
          "HTTP-Referer": process.env.YOUR_SITE_URL || "http://localhost:3000",
          "X-Title": process.env.YOUR_APP_NAME || "DX_Ontology_System"
        },
        timeout: 60000
      }
    );

    let sparql = res.data.choices?.[0]?.message?.content || "";
    
    // Clean up response (remove markdown code blocks if present)
    sparql = sparql.trim();
    if (sparql.startsWith("```sparql")) {
      sparql = sparql.replace(/^```sparql\s*/, "").replace(/```\s*$/, "");
    } else if (sparql.startsWith("```")) {
      sparql = sparql.replace(/^```\s*/, "").replace(/```\s*$/, "");
    }
    
    console.log('✅ Generated SPARQL:', sparql);
    return sparql;
    
  } catch (error) {
    console.error('❌ Error generating SPARQL:', error.message);
    throw error;
  }
}

/**
 * Answer natural language question by:
 * 1. Converting to SPARQL
 * 2. Executing on GraphDB
 * 3. Formatting response in natural language
 */
export async function answerQuestion(question) {
  try {
    // Step 1: Generate SPARQL
    const sparql = await generateSPARQL(question);
    
    // Step 2: Execute query
    console.log('🔍 Executing SPARQL query...');
    const results = await runSelect(sparql);
    
    // Step 3: Format results with LLM
    console.log(`✅ Got ${results.results?.bindings?.length || 0} results`);
    
    const answer = await formatResults(question, sparql, results);
    
    return {
      question,
      sparql,
      results: results.results?.bindings || [],
      answer
    };
    
  } catch (error) {
    console.error('❌ Error answering question:', error.message);
    throw error;
  }
}

/**
 * Smart answer: Retrieve all relevant data then let LLM filter and answer
 * Better for complex questions that require reasoning
 */
export async function answerQuestionSmart(question) {
  try {
    console.log('🧠 Using smart retrieval strategy...');
    
    // Step 1: Retrieve ALL relevant entities based on question context
    let retrievalQuery = '';
    
    // Detect question type and retrieve appropriate data
    const lowerQ = question.toLowerCase();
    
    if (lowerQ.includes('technology') || lowerQ.includes('tech') || lowerQ.includes('เทคโนโลยี')) {
      // Get all tech products with their properties
      retrievalQuery = `
PREFIX : <http://localhost:3000/ontology/dx#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>

SELECT ?tech ?techName ?techLabel ?project ?projectName
WHERE {
  ?tech a :TechProduct .
  OPTIONAL { ?tech :productName ?techName }
  OPTIONAL { ?tech rdfs:label ?techLabel }
  OPTIONAL { 
    ?project :hasTechProduct ?tech .
    ?project :projectName ?projectName .
  }
}
LIMIT 200`;
    } else if (lowerQ.includes('project') || lowerQ.includes('โปรเจกต์')) {
      // Get all projects with comprehensive details
      retrievalQuery = `
PREFIX : <http://localhost:3000/ontology/dx#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>

SELECT ?project ?projectName ?projectDescription ?tech ?techName ?org ?orgName ?result ?resultLabel 
       ?dimension ?dimensionLabel ?phase ?phaseLabel ?kpi ?kpiLabel
WHERE {
  ?project a :DXProject .
  OPTIONAL { ?project rdfs:label ?projectName }
  OPTIONAL { ?project :projectDescription ?projectDescription }
  OPTIONAL { 
    ?project :hasTechProduct ?tech .
    OPTIONAL { ?tech rdfs:label ?techName }
  }
  OPTIONAL {
    ?project :hasProjectDetail ?org .
    ?org a :Organization .
    OPTIONAL { ?org rdfs:label ?orgName }
  }
  OPTIONAL {
    ?project :hasProjectResult ?result .
    OPTIONAL { ?result rdfs:label ?resultLabel }
  }
  OPTIONAL {
    ?project :hasDimension ?dimension .
    OPTIONAL { ?dimension rdfs:label ?dimensionLabel }
  }
  OPTIONAL {
    ?project :isCurrentlyInPhase ?phase .
    OPTIONAL { ?phase rdfs:label ?phaseLabel }
  }
  OPTIONAL {
    ?project :hasKPI ?kpi .
    OPTIONAL { ?kpi rdfs:label ?kpiLabel }
  }
}
LIMIT 500`;
    } else {
      // Default: Get all projects with comprehensive details
      retrievalQuery = `
PREFIX : <http://localhost:3000/ontology/dx#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>

SELECT DISTINCT ?project ?projectName ?projectDescription ?tech ?techName ?org ?orgName 
       ?result ?resultLabel ?dimension ?dimensionLabel ?phase ?phaseLabel ?kpi ?kpiLabel
       ?budgetAmount ?budgetSource
WHERE {
  ?project a :DXProject .
  ?project rdfs:label ?projectName .
  OPTIONAL { ?project :projectDescription ?projectDescription }
  
  OPTIONAL { 
    ?project :hasTechProduct ?tech .
    ?tech rdfs:label ?techName .
  }
  OPTIONAL {
    ?project :hasProjectDetail ?detail .
    ?detail a :Organization .
    ?detail rdfs:label ?orgName .
  }
  OPTIONAL {
    ?project :hasProjectDetail ?budgetDetail .
    ?budgetDetail :budgetAmount ?budgetAmount .
    OPTIONAL { ?budgetDetail :budgetSource ?budgetSource }
  }
  OPTIONAL {
    ?project :hasProjectResult ?result .
    ?result rdfs:label ?resultLabel .
  }
  OPTIONAL {
    ?project :hasDimension ?dimension .
    ?dimension rdfs:label ?dimensionLabel .
  }
  OPTIONAL {
    ?project :isCurrentlyInPhase ?phase .
    ?phase rdfs:label ?phaseLabel .
  }
  OPTIONAL {
    ?project :hasKPI ?kpi .
    ?kpi rdfs:label ?kpiLabel .
  }
}
LIMIT 1000`;
    }
    
    console.log('🔍 Retrieving data:', retrievalQuery);
    const results = await runSelect(retrievalQuery);
    const bindings = results.results?.bindings || [];
    
    console.log(`✅ Retrieved ${bindings.length} records`);
    console.log('🔬 Sample bindings:', JSON.stringify(bindings.slice(0, 2), null, 2));
    
    if (bindings.length === 0) {
      return {
        question,
        sparql: retrievalQuery,
        results: [],
        answer: "ไม่พบข้อมูลในระบบ"
      };
    }
    
    // Group data by project (only for comprehensive project queries)
    let dataContext, structuredData;
    
    if (retrievalQuery.includes('budgetAmount') || question.toLowerCase().includes('video') || 
        question.toLowerCase().includes('photo') || question.toLowerCase().includes('link') ||
        question.toLowerCase().includes('url') || question.toLowerCase().includes('resource') ||
        question.includes('รูปภาพ') || question.includes('วิดีโอ') || question.includes('ลิงค์')) {
      // Group data by project for better analysis
      const projectMap = {};
      bindings.forEach(b => {
        const projName = b.projectName?.value || 'Unknown';
        if (!projectMap[projName]) {
          projectMap[projName] = {
            name: projName,
            projectDescription: b.projectDescription?.value || null,
            technologies: new Set(),
            organizations: new Set(),
            results: new Set(),
            dimensions: new Set(),
            phases: new Set(),
            kpis: new Set(),
            budgetAmount: null,
            budgetSource: null
          };
        }
        
        // Always use first non-null projectDescription
        if (b.projectDescription?.value && !projectMap[projName].projectDescription) {
          projectMap[projName].projectDescription = b.projectDescription.value;
        }
        
        if (b.techName?.value) projectMap[projName].technologies.add(b.techName.value);
        if (b.orgName?.value) projectMap[projName].organizations.add(b.orgName.value);
        if (b.resultLabel?.value) projectMap[projName].results.add(b.resultLabel.value);
        if (b.dimensionLabel?.value) projectMap[projName].dimensions.add(b.dimensionLabel.value);
        if (b.phaseLabel?.value) projectMap[projName].phases.add(b.phaseLabel.value);
        if (b.kpiLabel?.value) projectMap[projName].kpis.add(b.kpiLabel.value);
        if (b.budgetAmount?.value) projectMap[projName].budgetAmount = b.budgetAmount.value;
        if (b.budgetSource?.value) projectMap[projName].budgetSource = b.budgetSource.value;
      });
      
      // Convert Sets to Arrays
      structuredData = Object.values(projectMap).map(p => ({
        name: p.name,
        projectDescription: p.projectDescription,
        budgetAmount: p.budgetAmount,
        budgetSource: p.budgetSource,
        technologies: Array.from(p.technologies),
        organizations: Array.from(p.organizations),
        results: Array.from(p.results),
        dimensions: Array.from(p.dimensions),
        phases: Array.from(p.phases),
        kpis: Array.from(p.kpis)
      }));
      
      dataContext = JSON.stringify(structuredData, null, 2);
    } else {
      // Use raw bindings for other queries
      structuredData = bindings;
      dataContext = JSON.stringify(bindings, null, 2);
    }
    
    // Step 2: Let LLM analyze and answer from retrieved data
    console.log('🤖 Analyzing data with LLM...');
    const res = await axios.post(
      LLM_URL,
      {
        model: LLM_MODEL,
        messages: [
          {
            role: "system",
            content: `You are a helpful AI assistant answering questions about Digital Transformation projects.

Rules:
- Answer based ONLY on the provided data
- If information is not in the data, say so clearly
- Be concise and clear
- Respond in the same language as the question

CRITICAL - When asked for video/photo/image/link/URL/resources/evidence:
- Look for "projectDescription" field in the data
- Extract ALL URLs from projectDescription (look for http://, https://, www., Resources:, Images:, | Resources:)
- List the URLs clearly in your answer
- If projectDescription contains URLs after "Resources:" or "Images:" or "| Resources:", extract and show them
- Format: "Found resources: [URL1], [URL2], [URL3]"
- If no URLs found in projectDescription, say "No video/photo links found in the data"`
          },
          {
            role: "user",
            content: `Here is data from our knowledge base (structured by project):

${dataContext}

Question: ${question}

Please answer the question based on the data above. If the question asks for videos, photos, or links, extract and list ALL URLs from the projectDescription field.`
          }
        ],
        temperature: 0.3,
        max_tokens: 500
      },
      {
        headers: {
          Authorization: `Bearer ${process.env.API_KEY}`,
          "Content-Type": "application/json",
          "HTTP-Referer": process.env.YOUR_SITE_URL || "http://localhost:3000",
          "X-Title": process.env.YOUR_APP_NAME || "DX_Ontology_System"
        },
        timeout: 60000
      }
    );

    const answer = res.data.choices?.[0]?.message?.content || "ไม่สามารถวิเคราะห์ข้อมูลได้";
    console.log('✅ Generated smart answer');
    
    return {
      question,
      sparql: retrievalQuery,
      results: structuredData || bindings,
      answer,
      method: 'smart_retrieval'
    };
    
  } catch (error) {
    console.error('❌ Error in smart answer:', error.message);
    throw error;
  }
}

/**
 * Format SPARQL results into natural language answer
 */
async function formatResults(question, sparql, results) {
  try {
    const bindings = results.results?.bindings || [];
    
    if (bindings.length === 0) {
      return "ไม่พบข้อมูลที่ตรงกับคำถามของคุณในระบบ";
    }
    
    // Format results as text
    const resultsText = JSON.stringify(bindings, null, 2);
    
    console.log('🤖 Formatting results into natural language...');
    
    const res = await axios.post(
      LLM_URL,
      {
        model: LLM_MODEL,
        messages: [
          {
            role: "system",
            content: "You explain query results naturally. Answer in Thai for Thai questions, English for English questions."
          },
          {
            role: "user",
            content: `Question: ${question}

Query results:
${resultsText}

Important: 
- Use "value" field from results, NOT URIs
- For results (?resultLabel), show the actual description/text
- Be specific with numbers and names

Answer the question:`
          }
        ],
        temperature: 0.5,
        max_tokens: 500
      },
      {
        headers: {
          Authorization: `Bearer ${process.env.API_KEY}`,
          "Content-Type": "application/json",
          "HTTP-Referer": process.env.YOUR_SITE_URL || "http://localhost:3000",
          "X-Title": process.env.YOUR_APP_NAME || "DX_Ontology_System"
        },
        timeout: 60000
      }
    );

    const answer = res.data.choices?.[0]?.message?.content || "ไม่สามารถสร้างคำตอบได้";
    console.log('✅ Generated answer');
    
    return answer;
    
  } catch (error) {
    console.error('❌ Error formatting results:', error.message);
    // Fallback: return raw results
    return `พบข้อมูล ${results.results?.bindings?.length || 0} รายการ`;
  }
}
